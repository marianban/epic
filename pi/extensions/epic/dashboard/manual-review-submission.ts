import { canRepairReviewedTask } from '../failure-review.ts'
import { currentManualReview } from '../manual-review.ts'
import { canApproveTask, reviewPhase } from '../task-review-policy.ts'
import { hasPendingFinalVerification } from '../final-verification-status.ts'
import type { TaskVerificationRecord } from '../verification-types.ts'

export function manualReviewSubmission(record: TaskVerificationRecord): {
  kind: 'manual' | 'approve' | 'grant' | 'verify' | 'incomplete'
  label: string
} {
  if (!record.report) throw new Error('No human-review report is available.')
  const review = currentManualReview(record)
  if (record.report.usage.remainingMs <= 0 && record.schedule.phase !== 'done' &&
      !review.items.some((item) => item.status === 'failed'))
    return { kind: 'verify', label: 'Continue (+15 minutes)' }
  if (canRepairReviewedTask(record) || review.items.some((item) => item.status === 'failed')) {
    return { kind: 'grant', label: 'Continue (request fixes)' }
  }
  if (hasPendingFinalVerification(record))
    return { kind: 'verify', label: 'Continue (+15 minutes)' }
  const phase = reviewPhase(record)
  if (phase === 'resolved')
    return { kind: 'manual', label: 'Continue to manual review' }
  if (phase === 'failures')
    return { kind: 'incomplete', label: 'Continue (complete failure review)' }
  if (!canApproveTask(record))
    return { kind: 'incomplete', label: 'Continue (complete manual review)' }
  return { kind: 'approve', label: 'Continue (approve task)' }
}
