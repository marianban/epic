import { canRepairReviewedTask } from '../failure-review.ts'
import { currentManualReview } from '../manual-review.ts'
import { canApproveTask, reviewPhase } from '../task-review-policy.ts'
import { hasPendingFinalVerification, interruptedReview } from '../final-verification-status.ts'
import type { TaskVerificationRecord } from '../verification-types.ts'

export function manualReviewSubmission(record: TaskVerificationRecord): {
  kind: 'manual' | 'approve' | 'grant' | 'verify' | 'incomplete'
  label: string
} {
  if (!record.report) throw new Error('No human-review report is available.')
  const manualFailures = currentManualReview(record).items.some(item => item.status === 'failed')
  if (!manualFailures && interruptedReview(record.report))
    return { kind: 'verify', label: 'Resume verification (+15 minutes)' }
  if (record.report.usage.remainingMs <= 0 && record.schedule.phase !== 'done' &&
      !manualFailures)
    return { kind: 'verify', label: 'Continue (+15 minutes)' }
  if (canRepairReviewedTask(record) || manualFailures) {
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
