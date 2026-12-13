import { evaluateCriteria } from '../criterion-evaluation.ts'
import type { EpicStage, EpicTask } from '../types.ts'
import type {
  TaskVerificationRecord,
  VerificationCycle,
} from '../verification-types.ts'
import type { CriteriaProgress } from './types.ts'

// A targeted check replaces only the observations it has actually made.
// Stop at a new full run, a repair, or a change to the verification plan.
function liveCycle(
  record: TaskVerificationRecord
): VerificationCycle | undefined {
  const latest = record.cycles.at(-1)
  const revision = record.invocations.filter((i) => i.kind === 'repair').length
  if (
    !latest ||
    latest.invalidated ||
    latest.candidateRevision !== revision ||
    latest.plan?.criterionVersion !== record.criterionVersion ||
    latest.plan?.version !== record.plan?.version
  )
    return undefined
  if (latest.kind !== 'targeted') return latest
  const evidence = new Map(latest.evidence.map((e) => [e.obligationId, e]))
  for (let i = record.cycles.length - 2; i >= 0; i--) {
    const prior = record.cycles[i]
    if (
      prior.invalidated ||
      prior.candidateRevision !== revision ||
      prior.plan?.criterionVersion !== record.criterionVersion ||
      prior.plan?.version !== record.plan?.version
    )
      break
    if (prior.completed) {
      for (const entry of prior.evidence) {
        if (!evidence.has(entry.obligationId))
          evidence.set(entry.obligationId, entry)
      }
    }
    if (prior.kind !== 'targeted') break
  }
  return { ...latest, evidence: [...evidence.values()] }
}

export function criteriaProgress(
  task: EpicTask,
  stage: EpicStage,
  record: TaskVerificationRecord | undefined
): CriteriaProgress {
  const total = task.acceptanceCriteria.length
  const counts = { passed: 0, failed: 0, inconclusive: 0, total }
  if (!record) return counts
  if (
    record.taskId !== task.id ||
    record.criteria.length !== total ||
    record.criteria.some((c, i) => c.text !== task.acceptanceCriteria[i])
  ) {
    throw new Error(`Verification criteria do not match task ${task.id}.`)
  }
  const report =
    stage === 'awaiting_task_review' || stage === 'finalizing_report'
      ? record.report
      : undefined
  const cycle = report ? undefined : liveCycle(record)
  const criteria =
    report?.criteria ??
    (cycle ? evaluateCriteria(record, cycle.identity, cycle) : [])
  for (const criterion of criteria) {
    if (criterion.status === 'met') counts.passed++
    else if (criterion.status === 'not_met') counts.failed++
    else {
      // Missing checks are pending until the cycle settles. An explicit
      // inconclusive result or human-only check can be shown immediately.
      const unresolved = criterion.evidence.some(
        (e) => e.outcome === 'inconclusive' && e.gap !== 'not_attempted'
      )
      if (
        unresolved ||
        report ||
        (cycle?.completed && criterion.status === 'partially_met')
      ) {
        counts.inconclusive++
      }
    }
  }
  return counts
}
