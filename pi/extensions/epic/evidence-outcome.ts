import type {
  EvidenceOutcome,
  SuspectedFailure,
  HumanReviewReport,
} from './verification-types.ts'

export function suspectedFailureProblem(
  outcome: EvidenceOutcome,
  value: SuspectedFailure | undefined
): string | undefined {
  if (outcome !== 'likely-fail') {
    if (value !== undefined)
      return `Only likely-fail evidence may include suspectedFailure. Remove suspectedFailure for outcome ${outcome}.`
    return
  }
  if (
    !value ||
    [value.contradiction, value.uncertainty, value.confirmationCheck].some(
      (field) => typeof field !== 'string' || !field.trim()
    )
  )
    return 'Likely-fail requires suspectedFailure with contradiction, uncertainty, and confirmationCheck.'
}

export function assertSuspectedFailure(
  outcome: EvidenceOutcome,
  value: SuspectedFailure | undefined
): void {
  const problem = suspectedFailureProblem(outcome, value)
  if (problem) throw new Error(problem)
}

export function hasLikelyFailure(report: HumanReviewReport): boolean {
  return report.criteria.some((criterion) =>
    criterion.evidence.some((evidence) => evidence.outcome === 'likely-fail')
  )
}
