import { currentManualReview } from './manual-review.ts'
import { hasPendingFinalVerification, interruptedReview } from './final-verification-status.ts'
import { reviewFailures, isFailureDismissed } from './failure-review.ts'
import type { HumanReviewReport, TaskVerificationRecord } from './verification-types.ts'

export function reviewPhase(record: TaskVerificationRecord): 'failures' | 'resolved' | 'manual' {
  const failures = reviewFailures(record)
  if (!failures.length) return 'manual'
  if (!failures.every(isFailureDismissed)) return 'failures'
  return currentManualReview(record).failureReviewCompletedAt === undefined ? 'resolved' : 'manual'
}

export function canApproveTask(record: TaskVerificationRecord): boolean {
  const report = record.report
  if (!report) throw new Error('No human-review report is available.')
  if (interruptedReview(report) || hasPendingFinalVerification(record) || reviewPhase(record) !== 'manual') return false
  const { items, failureReviewCompletedAt } = currentManualReview(record)
  return items.length > 0 && items.every(item => item.status === 'passed') &&
    (report.readiness !== 'issues_remaining' || failureReviewCompletedAt !== undefined)
}

/** Missing evidence is not a defect that an implementation repair can address. */
export function canRepairTask(
  readiness: HumanReviewReport['readiness'] | undefined,
  manualFailures: boolean
): boolean {
  return manualFailures || readiness === 'issues_remaining'
}

export function assertTaskRepairAvailable(
  readiness: HumanReviewReport['readiness'],
  manualFailures: boolean
): void {
  if (canRepairTask(readiness, manualFailures)) return
  if (readiness === 'verified')
    throw new Error('The current task is already verified; no repair is needed.')
  throw new Error(
    'No actionable failure is recorded. Review the unresolved evidence manually.'
  )
}
