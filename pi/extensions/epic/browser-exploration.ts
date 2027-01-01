import { randomUUID } from 'node:crypto'
import { validateAcceptanceEvidence } from './acceptance-validation.ts'
import { openBrowserBridge } from './browser-bridge.ts'
import {
  browserProbeArtifacts,
  type BrowserProbe,
} from './browser-evidence-types.ts'
import type { BrowserExecution } from './browser-execution.ts'
import { taskHistory } from './task-history.ts'
import { verificationInputs } from './verification-checkpoint.ts'
import type { VerificationDependencies } from './verification-runner.ts'
import type { VerificationStore } from './verification-store.ts'
import type { EpicDomainState } from './types.ts'
import type {
  AcceptanceEvidence,
  TaskVerificationRecord,
  VerificationCycle,
  VerificationOperation,
  VerificationPlan,
} from './verification-types.ts'

function remainingPlan(plan: VerificationPlan, retained: AcceptanceEvidence[]) {
  const resolved = new Set(retained.map((e) => e.obligationId))
  const obligations = plan.obligations.filter((o) => !resolved.has(o.id))
  const criteria = plan.criteria.filter((c) =>
    obligations.some((o) => o.criterionId === c.id)
  )
  return { ...plan, criteria, obligations }
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export async function exploreBrowserObligations(input: {
  state: EpicDomainState
  cycle: VerificationCycle
  plan: VerificationPlan
  record: TaskVerificationRecord
  store: VerificationStore
  dependencies: VerificationDependencies
  operation: VerificationOperation
  retry: <T>(work: () => Promise<T>) => Promise<T>
  root: string
  connectedBrowser(): Promise<BrowserExecution>
}) {
  const {
    state,
    cycle,
    plan,
    record,
    store,
    dependencies,
    operation,
    retry,
    root,
    connectedBrowser,
  } = input
  const browserPlan = {
    ...plan,
    obligations: plan.obligations.filter((o) => o.method === 'agent_browser'),
  }
  const probes: BrowserProbe[] = []
  cycle.probes = probes
  const other = cycle.evidence.filter((e) => e.method !== 'agent_browser')
  let retained: AcceptanceEvidence[] = []
  let errors: string[] = []

  function publish(results: AcceptanceEvidence[]) {
    cycle.evidence = [...other, ...results]
  }

  async function unchanged() {
    return (
      record.plan &&
      cycle.checkpoint &&
      cycle.checkpoint.inputs ===
        (await verificationInputs(cycle, record.plan, dependencies))
    )
  }

  async function validate(results: AcceptanceEvidence[]) {
    const checked = await validateAcceptanceEvidence(
      results,
      browserPlan,
      cycle.identity,
      cycle.attempt,
      root
    )
    retained = checked.evidence
    errors = [...new Set([...errors, ...checked.problems])]
    publish(retained)
  }

  try {
    await retry(async () => {
      if (retained.length) {
        // Recheck stored artifacts and candidate inputs after charging the shared retry.
        if (await unchanged()) await validate(retained)
        else {
          retained = []
          errors = [
            'Verification inputs changed. Recheck all browser obligations.',
          ]
          publish(retained)
        }
      }
      const pending = remainingPlan(browserPlan, retained)
      if (!pending.obligations.length) return
      const scope = await connectedBrowser()
      const invocationId = randomUUID()
      const start = probes.length
      const bridge = await openBrowserBridge(scope, pending, {
        invocationId,
        probes,
        limits: dependencies.browserProbeLimits,
        async persistConclusion(result) {
          cycle.evidence = cycle.evidence.filter(
            (e) => e.obligationId !== result.obligationId
          )
          cycle.evidence.push(result)
          await store.write(record)
        },
      })
      const prior = retained
      try {
        let failure: Error | undefined
        try {
          await dependencies.explore(
            state,
            pending,
            {
              ...operation,
              taskHistory: taskHistory(record, 'verifier'),
              bridge: { ...bridge, invocationId },
            },
            errors
          )
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
        } finally {
          // A later probe revokes the earlier conclusion. Only the live bridge set can be merged.
          await bridge.close()
          publish(prior)
        }
        cycle.artifacts.push(
          ...probes.slice(start).flatMap(browserProbeArtifacts),
          ...bridge.evidence.flatMap((e) => e.artifacts)
        )
        if (!scope.browser.isConnected() || scope.crashed) {
          errors = ['Browser crashed during exploration.']
          throw new Error(errors[0], { cause: failure })
        }
        if (prior.length && !(await unchanged())) {
          retained = []
          publish(retained)
          throw new Error(
            'Verification inputs changed during browser retry. Cannot combine evidence.'
          )
        }
        errors = []
        await validate([...prior, ...bridge.evidence])
        if (errors.length) {
          if (failure) errors.unshift(failure.message)
          throw new Error('Invalid verifier evidence: ' + errors.join(' '), {
            cause: failure,
          })
        }
        if (failure) {
          // The agent exited after submitting all conclusions. Surface the error without an empty retry.
          cycle.problems.push({
            stage: 'browser_exploration',
            obligationIds: pending.obligations.map((o) => o.id),
            message: 'Verifier exploration: ' + failure.message,
          })
        }
      } finally {
        await store.write(record)
      }
    })
  } catch (error) {
    cycle.problems.push({
      stage: 'browser_exploration',
      obligationIds: remainingPlan(browserPlan, retained).obligations.map(
        (o) => o.id
      ),
      message: 'Verifier exploration: ' + errorText(error),
    })
  }
}
