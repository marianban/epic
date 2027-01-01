import { exploreBrowserObligations } from './browser-exploration.ts'
import { checkpointStage } from './verification-checkpoint.ts'
import { randomUUID } from 'node:crypto'
import {
  collectProjectChanges,
  verifyProjectChanges,
} from './verification-project-changes.ts'
import { BrowserExecution } from './browser-execution.ts'
import { verifyPlannedCommand } from './verification-command-correction.ts'
import { persistImmutableJsonArtifact } from './persistence.ts'
import type { VerificationDependencies } from './verification-runner.ts'
import type { VerificationStore } from './verification-store.ts'
import type { EpicDomainState } from './types.ts'
import type {
  AcceptanceEvidence,
  VerificationCycle,
  VerificationOperation,
  TaskVerificationRecord,
} from './verification-types.ts'

export async function collectObservations(
  initial: EpicDomainState,
  cycle: VerificationCycle,
  record: TaskVerificationRecord,
  store: VerificationStore,
  dependencies: VerificationDependencies,
  operation: VerificationOperation,
  retry: <T>(work: () => Promise<T>) => Promise<T>,
  root: string
) {
  let state = initial
  const { identity, plan } = cycle
  if (!plan) throw new Error('Observations require a plan.')
  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : String(error)
  let snapshot: Awaited<ReturnType<typeof collectProjectChanges>> | undefined
  let browser: BrowserExecution | undefined
  async function connectedBrowser() {
    if (browser && (!browser.browser.isConnected() || browser.crashed)) {
      await browser.close()
      browser = undefined
    }
    browser ??= await BrowserExecution.open({
      state,
      operation,
      executablePath: dependencies.executablePath,
      maxOutputBytes: dependencies.maxOutputBytes,
      artifactRoot: root,
      identity,
      attempt: cycle.attempt,
      nowMs: () => dependencies.clock.nowMs(),
    })
    return browser
  }
  const activity = cycle.activity
  if (!activity) throw new Error('Verification activity is required.')
  const scripted = plan.obligations.filter(
    (o) => o.method !== 'agent_browser' && o.method !== 'source_review'
  )
  const browserRequired =
    cycle.target?.kind === 'smoke' ||
    cycle.additionalTargets?.some(item => item.kind === 'smoke') ||
    state.tasks?.[state.currentTaskIndex]?.requiredChecks.includes(
      'browser-smoke'
    ) === true ||
    plan.obligations.some((o) => o.steps || o.method === 'agent_browser')
  try {
    if (browserRequired && activity.smoke !== 'reused') {
      activity.smoke = 'interrupted'
      try {
        cycle.smoke = await retry(async () => {
          const scope = await connectedBrowser()
          cycle.browserOpened = true
          const smoke = await scope.smoke()
          if (!scope.browser.isConnected() || scope.crashed)
            throw new Error(
              'Browser crashed during smoke. ' +
                smoke.findings.map((f) => f.message).join(' ')
            )
          return smoke
        })
        if (!cycle.smoke.passed)
          cycle.problems.push({
            stage: 'browser_smoke',
            obligationIds: [],
            message: `Browser smoke: ${cycle.smoke.findings.map((f) => f.message).join('; ')}`,
          })
        state = {
          ...state,
          lastBrowserSmokeResultPath: await persistImmutableJsonArtifact(
            state,
            `checks/${randomUUID()}-smoke.json`,
            cycle.smoke
          ),
        }
        if (state.lastBrowserSmokeResultPath)
          cycle.artifacts.push(state.lastBrowserSmokeResultPath)
        cycle.state = state
        await checkpointStage(cycle, 'smoke')
        await store.write(record)
      } catch (error) {
        if (browser && (!browser.browser.isConnected() || browser.crashed)) {
          await browser.close()
          browser = undefined
        }
        cycle.problems.push({
          stage: cycle.browserOpened ? 'browser_smoke' : 'browser_setup',
          obligationIds: [],
          message: `Browser scope: ${errorText(error)}`,
        })
      }
    } else if (
      activity.smoke === 'reused' &&
      plan.obligations.some(
        (o) =>
          o.method === 'agent_browser' ||
          (o.steps && activity.checks !== 'reused')
      )
    ) {
      await retry(connectedBrowser)
    }
    if (scripted.length && activity.checks !== 'reused') {
      activity.checks = 'interrupted'
      for (const obligation of scripted) {
        try {
          operation.remainingMs()
          let result: AcceptanceEvidence
          const steps = obligation.steps
          if (obligation.method === 'human_only')
            result = {
              obligationId: obligation.id,
              criterionId: obligation.criterionId,
              expected: obligation.expected,
              actual: obligation.reason ?? 'Human confirmation required.',
              outcome: 'inconclusive',
              gap: 'human_only',
              method: obligation.method,
              artifacts: [],
              attempt: cycle.attempt,
              identity,
            }
          else if (obligation.method === 'project_changes') {
            snapshot ??= await collectProjectChanges(state)
            result = await verifyProjectChanges(
              state,
              snapshot,
              obligation,
              identity,
              cycle.attempt,
              undefined
            )
          } else if (steps && browser)
            result = await retry(async () => {
              const scope = await connectedBrowser()
              const evidence = await scope.scenario(obligation, steps)
              if (!scope.browser.isConnected() || scope.crashed) {
                cycle.artifacts.push(...evidence.artifacts)
                throw new Error(
                  'Browser crashed during scenario. ' + evidence.actual
                )
              }
              return evidence
            })
          else if (obligation.execution)
            result = await retry(() =>
              verifyPlannedCommand(
                state,
                plan,
                obligation,
                cycle,
                record,
                store,
                root,
                operation,
                dependencies
              )
            )
          else
            result = {
              obligationId: obligation.id,
              criterionId: obligation.criterionId,
              expected: obligation.expected,
              actual: obligation.steps
                ? 'Browser scope unavailable.'
                : 'No executable static check.',
              outcome: 'inconclusive',
              gap: obligation.steps ? 'blocked' : 'inconclusive',
              method: obligation.method,
              artifacts: [],
              attempt: cycle.attempt,
              identity,
            }
          cycle.evidence.push(result)
        } catch (error) {
          operation.remainingMs()
          if (browser && (!browser.browser.isConnected() || browser.crashed)) {
            await browser.close()
            browser = undefined
          }
          const reason = errorText(error)
          cycle.problems.push({
            stage: 'obligation',
            obligationIds: [obligation.id],
            message: `${obligation.id}: ${reason}`,
          })
          cycle.evidence.push({
            obligationId: obligation.id,
            criterionId: obligation.criterionId,
            expected: obligation.expected,
            actual: reason,
            outcome: 'inconclusive',
            gap: 'blocked',
            method: obligation.method,
            artifacts: [],
            attempt: cycle.attempt,
            identity,
          })
        }
        await store.write(record)
      }
      await checkpointStage(cycle, 'checks')
      await store.write(record)
    }
    if (plan.obligations.some((o) => o.method === 'agent_browser')) {
      if (browser) {
        await exploreBrowserObligations({
          state, cycle, plan, record, store, dependencies, operation, retry, root, connectedBrowser,
        })
      } else {
        const actual =
          cycle.problems
            .filter(
              (p) => p.stage === 'browser_setup' || p.stage === 'browser_smoke'
            )
            .map((p) => p.message)
            .join(' ') || 'Runtime browser scope unavailable.'
        cycle.problems.push({
          stage: 'browser_exploration',
          obligationIds: plan.obligations
            .filter((o) => o.method === 'agent_browser')
            .map((o) => o.id),
          message: `Agent browser scenarios blocked: ${actual}`,
        })
        cycle.evidence.push(
          ...plan.obligations
            .filter((o) => o.method === 'agent_browser')
            .map((o) => ({
              obligationId: o.id,
              criterionId: o.criterionId,
              expected: o.expected,
              actual,
              outcome: 'inconclusive' as const,
              gap: 'blocked' as const,
              method: o.method,
              artifacts: [],
              attempt: cycle.attempt,
              identity,
            }))
        )
      }
    }
  } finally {
    await browser?.close()
  }
  return { state, snapshot }
}
