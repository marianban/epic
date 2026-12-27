import { caseOutcome } from './browser-case-evidence.ts'
import type {
  AcceptanceEvidence,
  VerificationCycle,
} from './verification-types.ts'

export interface CaseInspection {
  obligationId: string
  caseId: string
  status: 'supported' | 'disputed'
  reasoning: string
}

export function inspectedCase(
  cycle: VerificationCycle,
  evidence: AcceptanceEvidence,
  caseId: string
) {
  const review = cycle.evidenceReviews.find(
    (r) =>
      r.identity === evidence.identity &&
      r.obligationIds.includes(evidence.obligationId)
  )
  return review?.caseInspections?.find(
    (item) =>
      item.obligationId === evidence.obligationId && item.caseId === caseId
  )
}

/** Keep the verifier's original conclusion available alongside the independently supported outcome. */
export function reviewedCaseEvidence(
  cycle: VerificationCycle,
  evidence: AcceptanceEvidence
): AcceptanceEvidence {
  const results = evidence.conclusion?.caseResults
  if (!results) return evidence
  const supported: typeof results = []
  const gaps: string[] = []
  for (const result of results) {
    const inspection = inspectedCase(cycle, evidence, result.caseId)
    if (inspection?.status === 'supported') supported.push(result)
    else
      gaps.push(
        result.caseId +
          ': ' +
          (inspection?.reasoning ?? 'missing independent inspection')
      )
  }
  if (supported.length === results.length) return evidence
  const outcome = caseOutcome([
    'inconclusive',
    ...supported.map((c) => c.outcome),
  ])
  return {
    ...evidence,
    outcome,
    actual: [evidence.actual, ...gaps].join('; '),
    suspectedFailure:
      outcome === 'likely-fail'
        ? supported.find((c) => c.outcome === outcome)?.suspectedFailure
        : undefined,
    gap: outcome === 'inconclusive' ? 'inconclusive' : undefined,
    failure: outcome === 'inconclusive' ? 'verification' : 'application',
  }
}
