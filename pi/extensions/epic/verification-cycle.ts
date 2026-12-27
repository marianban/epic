import { needsBrowserInspection, browserObligationIds, recordBrowserInspection, validateBrowserEvidenceAssessment } from './browser-evidence-review.ts'
import { classifyEvidence } from './verification-outcomes.ts'
import { checkpointStage } from './verification-checkpoint.ts'
import { independentFindings } from './source-findings.ts'
import { collectSourceReview } from './source-review.ts'
import {
  collectProjectChanges,
  verifyProjectChanges,
} from './verification-project-changes.ts'
import { taskHistory } from './task-history.ts'
import {
  findingReviewContext,
  reconcileFindings,
} from './finding-reconciliation.ts'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ReviewResult, EpicDomainState } from './types.ts'
import type {
  VerificationCycle,
  VerificationStage,
  VerificationOperation,
  TaskVerificationRecord,
  FindingReviewContext,
} from './verification-types.ts'
import type { VerificationDependencies } from './verification-runner.ts'
import type { VerificationStore } from './verification-store.ts'
import { validateAcceptanceEvidence } from './acceptance-validation.ts'
import { collectObservations } from './verification-observations.ts'
import { persistImmutableJsonArtifact } from './persistence.ts'
import { cycleWork, hasBlockedPrerequisites } from './verification-schedule.ts'
import { obligationProblems } from './verification-problems.ts'

export async function executeVerificationCycle(
  initial: EpicDomainState,
  cycle: VerificationCycle,
  record: TaskVerificationRecord,
  store: VerificationStore,
  dependencies: VerificationDependencies,
  operation: VerificationOperation,
  retry: <T>(work: () => Promise<T>) => Promise<T>
): Promise<EpicDomainState> {
  let state = initial
  const { identity, plan } = cycle
  if (!plan) throw new Error('Verification cycle requires an explicit plan.')
  const scopes = plan.obligations.filter(
    (o) => o.method === 'project_changes' && o.changeCheck === 'scope'
  )
  let snapshot: Awaited<ReturnType<typeof collectProjectChanges>> | undefined
  const root = path.dirname(store.file)
  const { signal } = operation
  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : String(error)
  async function acceptReview(
    result: ReviewResult,
    context: FindingReviewContext,
    kind: 'semantic' | 'evidence'
  ) {
    const id = randomUUID()
    const reconciled = reconcileFindings(
      record.findings,
      context,
      result,
      id,
      dependencies.createFindingId,
      true
    )
    const artifact = await persistImmutableJsonArtifact(
      state,
      `reviews/${id}-reconciled.json`,
      reconciled.result
    )
    if (state.lastReviewResultPath)
      cycle.artifacts.push(state.lastReviewResultPath)
    record.findings = reconciled.findings
    record.findingReviews.push({
      id,
      cycleId: cycle.id,
      kind,
      context,
      result: reconciled.result,
    })
    state = { ...state, lastReviewResultPath: artifact }
    return reconciled.result
  }
  const activity = cycle.activity
  if (!activity) throw new Error('Verification activity is required.')
  for (const stage of [
    'fast',
    'full',
    'smoke',
    'checks',
    'observations',
    'validation',
    'evidence_review',
    'semantic_review',
    'aggregation',
  ] as const)
    activity[stage] ??= 'skipped'
  const checkpoint = async (stage: VerificationStage) => {
    cycle.state = state
    await checkpointStage(cycle, stage)
    await store.write(record)
  }
  verificationStages: try {
    for (const suite of ['fast', 'full'] as const) {
      if (activity[suite] === 'reused') continue
      activity[suite] = 'interrupted'
      try {
        const checked = await retry(() =>
          dependencies.checks(state, suite, operation)
        )
        state = checked.state
        cycle[suite] = checked.result
        cycle.state = state
        if (state.lastCheckResultPath)
          cycle.artifacts.push(state.lastCheckResultPath)
      } catch (error) {
        cycle.problems.push({
          stage: suite,
          obligationIds: [],
          message: `${suite}: ${errorText(error)}`,
        })
      }
      if (cycle[suite]?.passed) await checkpoint(suite)
      else {
        if (cycle[suite]) activity[suite] = 'fresh'
        await store.write(record)
      }
    }
    if (activity.observations !== 'reused') {
      activity.observations = 'interrupted'
      const collected = await collectObservations(
        state,
        cycle,
        record,
        store,
        dependencies,
        operation,
        retry,
        root
      )
      state = collected.state
      snapshot = collected.snapshot
      operation.remainingMs()
      await checkpoint('observations')
    }
    if (activity.validation !== 'reused') {
      activity.validation = 'interrupted'
      await collectSourceReview(
        state,
        cycle,
        operation,
        dependencies.reviewSource,
        retry
      )
      operation.remainingMs()
      const validated = await validateAcceptanceEvidence(
        cycle.evidence,
        plan,
        identity,
        cycle.attempt,
        root,
        {
          root: state.repositoryRoot,
          candidateRevision: cycle.candidateRevision,
        }
      )
      cycle.evidence = validated.evidence.map(classifyEvidence)
      cycle.problems.push(...obligationProblems(validated.problems, plan))
      cycle.artifacts.push(
        ...cycle.evidence.flatMap((e) => [
          ...e.artifacts,
          ...(e.attachments ?? []),
        ])
      )
      await checkpoint('validation')
    }
    // Review needs the complete suite results. Keep independent observations for resume.
    if (hasBlockedPrerequisites(cycle)) break verificationStages
    const semanticTargets = [cycle.target, ...(cycle.additionalTargets ?? [])]
      .flatMap(item => item?.kind === 'semantic' ? [item.id.slice('review:'.length)] : [])
    const semanticReview = cycle.kind !== 'targeted' || semanticTargets.length > 0 ||
      scopes.length > 0 || !!cycle.additionalTargets?.length
    if (
      activity.evidence_review !== 'reused' &&
      !semanticReview &&
      cycle.target?.kind === 'criterion' &&
      cycle.evidence.some((e) => e.method === 'agent_browser' && e.conclusion)
    ) {
      activity.evidence_review = 'interrupted'
      const obligationIds = browserObligationIds(cycle)
      try {
        const context = findingReviewContext(record.findings, undefined)
        const reviewed = await retry(() =>
          dependencies.reviewEvidence(
            state,
            cycle,
            { ...operation, taskHistory: taskHistory(record, 'reviewer') },
            context
          )
        )
        state = reviewed.state
        validateBrowserEvidenceAssessment(reviewed, cycle)
        const accepted = await acceptReview(
          reviewed.result,
          context,
          'evidence'
        )
        recordBrowserInspection(cycle, reviewed, accepted)
        if (state.lastReviewResultPath)
          cycle.artifacts.push(state.lastReviewResultPath)
        await checkpoint('evidence_review')
      } catch (error) {
        cycle.problems.push({
          stage: 'evidence_review',
          obligationIds,
          message: `Browser evidence review: ${errorText(error)}`,
        })
      }
    }
    if (activity.evidence_review === 'interrupted') break verificationStages
    if (
      activity.semantic_review !== 'reused' &&
      semanticReview
    )
      try {
        activity.semantic_review = 'interrupted'
        operation.remainingMs()
        if (scopes.length && !snapshot)
          snapshot = await collectProjectChanges(state)
        const context = findingReviewContext(record.findings, semanticTargets[0])
        if (semanticTargets.length > 1) context.additionalTargets = semanticTargets.slice(1)
        context.repairCandidates = cycleWork(cycle, plan).filter(item => item.action === 'repair').map(item => item.id)
        const reviewed = await retry(() =>
          dependencies.review(
            state,
            cycle,
            { ...operation, taskHistory: taskHistory(record, 'reviewer') },
            context
          )
        )
        state = reviewed.state
        const inspection = needsBrowserInspection(cycle)
          ? validateBrowserEvidenceAssessment(reviewed, cycle)
          : undefined
        cycle.review = await acceptReview(
          independentFindings(reviewed.result, cycle.evidence),
          context,
          'semantic'
        )
        if (snapshot && scopes.length) {
          const results = []
          for (const obligation of scopes)
            results.push(
              await verifyProjectChanges(
                state,
                snapshot,
                obligation,
                identity,
                cycle.attempt,
                cycle.review
              )
            )
          const scoped = await validateAcceptanceEvidence(
            results,
            { ...plan, obligations: scopes },
            identity,
            cycle.attempt,
            root
          )
          cycle.problems.push(...obligationProblems(scoped.problems, plan))
          cycle.evidence = cycle.evidence.filter(
            (e) => !scopes.some((o) => o.id === e.obligationId)
          )
          cycle.evidence.push(...scoped.evidence.map(classifyEvidence))
          cycle.artifacts.push(...scoped.evidence.flatMap((e) => e.artifacts))
        }
        if (state.lastReviewResultPath)
          cycle.artifacts.push(state.lastReviewResultPath)
        if (inspection) {
          recordBrowserInspection(cycle, inspection, cycle.review)
          activity.evidence_review = 'fresh'
        }
        await checkpoint('semantic_review')
      } catch (error) {
        cycle.problems.push({
          stage: 'semantic_review',
          obligationIds: [],
          message: `Semantic review: ${errorText(error)}`,
        })
      }
  } finally {
    cycle.state = state
    await store.write(record)
  }
  cycle.completed =
    !hasBlockedPrerequisites(cycle) &&
    !cycle.problems.some(
      (p) =>
        p.stage === 'semantic_review' ||
        (p.stage === 'evidence_review' &&
          p.message.startsWith('Browser evidence review: '))
    ) &&
    !signal.aborted &&
    store.remaining(record) > 0
  if (cycle.completed) await checkpoint('aggregation')
  else {
    activity.aggregation = 'interrupted'
    await store.write(record)
  }
  return state
}
