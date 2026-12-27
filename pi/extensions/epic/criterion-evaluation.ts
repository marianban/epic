import { reviewedCaseEvidence } from './browser-case-review.ts'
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
      const humanPass = cycle?.kind === 'final_full'
        ? cycle.humanPasses?.find(d => d.obligations.includes(obligation.id))
        : undefined
      const decision = humanPass ?? (obligation.method === 'human_only' ? confirmation : undefined)
      if (decision)
        return {
          obligationId: obligation.id,
          criterionId: criterion.id,
          expected: obligation.expected,
          actual: humanPass
            ? `Human Pass from report ${humanPass.reportId}. ${humanPass.reason}`
            : decision.reason,
          outcome: 'pass',
          method: 'human_only',
          artifacts: [],
          attempt: cycle?.attempt ?? 0,
          identity,
        } satisfies AcceptanceEvidence
      return (
        (observed && cycle && reviewedCaseEvidence(cycle, observed)) ??
        ({
          obligationId: obligation.id,
          criterionId: criterion.id,
          expected: obligation.expected,
          actual: obligation.specification
            ? 'Missing case evidence: ' + obligation.specification.cases.map(c => c.id).join(', ')
            : obligation.reason ?? 'No current validated evidence.',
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
