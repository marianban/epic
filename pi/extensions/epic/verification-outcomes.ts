import type {
  AcceptanceEvidence,
  HumanReviewReport,
  VerificationCycle,
} from './verification-types.ts'

export function classifyEvidence(
  entry: AcceptanceEvidence
): AcceptanceEvidence {
  if (entry.outcome === 'pass' || entry.gap === 'human_only') return entry
  if (entry.outcome !== 'inconclusive')
    return {
      ...entry,
      failure:
        entry.executionKind || entry.method === 'project_changes'
          ? 'deliverable'
          : 'application',
    }
  if (entry.gap === 'not_attempted') return { ...entry, failure: 'interrupted' }
  if (entry.gap === 'blocked') return { ...entry, failure: 'infrastructure' }
  if (entry.correctionExhausted) return { ...entry, failure: 'verification' }
  return entry
}

export function reviewDisagreements(
  cycle: VerificationCycle | undefined,
  criteria: HumanReviewReport['criteria']
) {
  return criteria.flatMap(({ id, text, status, evidence }) => {
    const assessment = cycle?.review?.acceptanceCriteria.find(
      (a) => a.criterion === id || a.criterion === text
    )
    if (!assessment || assessment.status === status) return []
    const observations = evidence
      .filter((e) => status === 'met' || e.outcome !== 'pass')
      .map((e) => e.obligationId + ' ' + e.outcome + ' — ' + e.actual)
    return [
      id +
        ' reviewer ' +
        assessment.status +
        ' (' +
        assessment.evidence +
        '), aggregate ' +
        status +
        '. ' +
        observations.join(' '),
    ]
  })
}
