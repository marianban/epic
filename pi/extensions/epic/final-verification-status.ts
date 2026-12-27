import type { HumanReviewReport, TaskVerificationRecord } from './verification-types.ts'

export function interruptedReview(report: HumanReviewReport): string | undefined {
  const cycle = report.cycle
  if (!cycle || cycle.completed) return undefined
  const stage = (['evidence_review', 'semantic_review'] as const)
    .find(key => cycle.activity?.[key] === 'interrupted')
  if (!stage) return undefined
  const reason = cycle.problems.find(p => p.stage === stage)?.message
    ?? cycle.problems.find(p => p.stage === 'interruption')?.message
  return reason ?? (stage === 'evidence_review'
    ? 'Browser evidence review did not finish.'
    : 'Semantic review did not finish.')
}

export const resumeReviewMessage =
  'Resume verification to add 15 minutes without increasing repair limits. Earlier findings remain in the report. Review must finish before approval.'

export function hasPendingFinalVerification(record: TaskVerificationRecord): boolean {
  return record.schedule.finalRequired
}

export function finalVerificationStatus(record: TaskVerificationRecord): string | undefined {
  if (!hasPendingFinalVerification(record)) return undefined
  const report = record.report
  const interruption = report?.cycle?.problems.find(p => p.stage === 'interruption')
  const reason = report && report.usage.remainingMs <= 0
    ? 'The task verification time allowance was exhausted.'
    : interruption?.message ?? report?.cycle?.problems.at(-1)?.message
      ?? 'Verification stopped before the required final pass completed.'
  return `Final verification pending. ${reason} Continue resumes verification and skips acceptance steps you passed on this revision. Approval requires the final pass to finish.`
}
