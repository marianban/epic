import { progressCriteria, progressCycle } from '../verification-progress.ts'
import type { EpicStage, EpicTask } from '../types.ts'
import type {
  TaskVerificationRecord,
  VerificationCycle,
} from '../verification-types.ts'
import type { CriteriaProgress } from './types.ts'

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
  return progressCycle(record, latest)
}

export function criteriaProgress(
  task: EpicTask,
  stage: EpicStage,
  record: TaskVerificationRecord | undefined
): CriteriaProgress {
  const total = task.acceptanceCriteria.length
  let recheck = 0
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
  // Keep the same progress view when an interrupted run enters human review.
  const interrupted =
    report?.cycle?.completed === false &&
    report.identity === record.cycles.at(-1)?.identity
  const cycle = !report || interrupted ? liveCycle(record) : undefined
  const criteria = cycle
    ? progressCriteria(record, cycle.identity, cycle)
    : (report?.criteria ?? [])
  for (const criterion of criteria) {
    if (criterion.revalidation) recheck++
    else if (criterion.status === 'met') counts.passed++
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
  return recheck ? { ...counts, recheck } : counts
}
