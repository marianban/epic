import { randomUUID } from 'node:crypto'
import { persistImmutableJsonArtifact } from './persistence.ts'
import { inspectProjectChanges } from './project-changes.ts'
import type { EpicDomainState, ReviewResult } from './types.ts'
import type {
  AcceptanceEvidence,
  VerificationObligation,
} from './verification-types.ts'

type Verdict = Pick<AcceptanceEvidence, 'outcome' | 'actual' | 'gap'>

function scopeVerdict(
  obligation: VerificationObligation,
  review: ReviewResult | undefined
): Verdict {
  const assessments = review?.acceptanceCriteria.filter(
    (c) => c.criterion === obligation.criterionId
  )
  if (
    assessments?.length !== 1 ||
    assessments[0].status === 'manual_review_pending'
  )
    return {
      outcome: 'inconclusive',
      gap: 'inconclusive',
      actual: 'Awaiting explicit scope review for ' + obligation.criterionId,
    }
  const assessment = assessments[0]
  return {
    outcome: assessment.status === 'met' ? 'pass' : 'fail',
    actual: assessment.evidence,
  }
}

export async function collectProjectChanges(state: EpicDomainState) {
  if (!state.taskBaselineSha)
    throw new Error('Project changes require a task baseline.')
  return inspectProjectChanges(state.repositoryRoot, state.taskBaselineSha)
}

export async function verifyProjectChanges(
  state: EpicDomainState,
  snapshot: Awaited<ReturnType<typeof collectProjectChanges>>,
  obligation: VerificationObligation,
  identity: string,
  attempt: number,
  review: ReviewResult | undefined
): Promise<AcceptanceEvidence> {
  if (obligation.changeCheck !== 'scope')
    throw new Error('Project change verification requires semantic scope review.')
  const verdict = scopeVerdict(obligation, review)
  const result: AcceptanceEvidence = {
    obligationId: obligation.id,
    criterionId: obligation.criterionId,
    expected: obligation.expected,
    method: 'project_changes',
    identity,
    attempt,
    ...verdict,
    actual:
      verdict.actual +
      '. Application changes ' +
      JSON.stringify(snapshot.changes),
    artifacts: [],
  }
  // The pending observation is replaced by the assessment after semantic review.
  if (!review) return result
  const artifact = await persistImmutableJsonArtifact(
    state,
    'artifacts/' + randomUUID() + '-project-changes.json',
    {
      ...result,
      snapshot,
      changeCheck: obligation.changeCheck,
    }
  )
  result.artifacts.push(artifact)
  return result
}
