import type {
  AcceptanceEvidence,
  HumanReviewReport,
  TaskVerificationRecord,
  VerificationCycle,
} from './verification-types.ts'

export function evaluateCriteria(
  record: TaskVerificationRecord,
  identity: string,
  cycle: VerificationCycle | undefined
): HumanReviewReport['criteria'] {
  return record.criteria.map((criterion) => {
    const obligations =
      record.plan?.obligations.filter((o) => o.criterionId === criterion.id) ??
      []
    const evidence = obligations.map((obligation) => {
      const confirmation = record.decisions.find(
        (d) =>
          d.kind === 'confirm' &&
          d.identity === identity &&
          d.obligations.includes(obligation.id)
      )
      const observed = cycle?.evidence.find(
        (e) => e.obligationId === obligation.id
      )
      if (confirmation && obligation.method === 'human_only')
        return {
          obligationId: obligation.id,
          criterionId: criterion.id,
          expected: obligation.expected,
          actual: confirmation.reason,
          outcome: 'pass',
          method: 'human_only',
          artifacts: [],
          attempt: cycle?.attempt ?? 0,
          identity,
        } satisfies AcceptanceEvidence
      return (
        observed ??
        ({
          obligationId: obligation.id,
          criterionId: criterion.id,
          expected: obligation.expected,
          actual: obligation.reason ?? 'No current validated evidence.',
          outcome: 'inconclusive',
          gap:
            obligation.method === 'human_only' ? 'human_only' : 'not_attempted',
          method: obligation.method,
          artifacts: [],
          attempt: cycle?.attempt ?? 0,
          identity,
        } satisfies AcceptanceEvidence)
      )
    })
    const status = evidence.some(
      (e) => e.outcome === 'fail' || e.outcome === 'likely-fail'
    )
      ? 'not_met'
      : evidence.length && evidence.every((e) => e.outcome === 'pass')
        ? 'met'
        : evidence.some((e) => e.outcome === 'pass')
          ? 'partially_met'
          : 'manual_review_pending'
    return {
      ...criterion,
      status,
      evidence,
    } as HumanReviewReport['criteria'][number]
  })
}
