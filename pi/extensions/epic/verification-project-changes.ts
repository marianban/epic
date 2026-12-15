import { randomUUID } from 'node:crypto'
import { persistImmutableJsonArtifact } from './persistence.ts'
import { inspectProjectChanges } from './project-changes.ts'
import type { EpicDomainState, ReviewResult } from './types.ts'
import type {
  AcceptanceEvidence,
  VerificationObligation,
} from './verification-types.ts'

type Verdict = Pick<AcceptanceEvidence, 'outcome' | 'actual' | 'gap'>

function pathVerdict(
  obligation: VerificationObligation,
  changed: string[]
): Verdict {
  const { paths, changeCheck } = obligation
  if (!paths?.length)
    throw new Error('Project change check requires explicit paths.')
  const matches = (file: string, entry: string) =>
    file === entry || file.startsWith(entry + '/')
  const touched = (entry: string) =>
    changed.some((file) => matches(file, entry))
  let violations: string[]
  switch (changeCheck) {
    case 'changed':
      violations = paths.filter((entry) => !touched(entry))
      break
    case 'unchanged':
      violations = paths.filter(touched)
      break
    case 'only':
      violations = changed.filter(
        (file) => !paths.some((entry) => matches(file, entry))
      )
      break
    default:
      throw new Error('Unknown project change check.')
  }
  return {
    outcome: violations.length ? 'fail' : 'pass',
    actual:
      changeCheck +
      ' ' +
      JSON.stringify(paths) +
      ', violations ' +
      JSON.stringify(violations),
  }
}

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
  const verdict =
    obligation.changeCheck === 'scope'
      ? scopeVerdict(obligation, review)
      : pathVerdict(
          obligation,
          snapshot.changes.map((c) => c.path)
        )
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
  if (obligation.changeCheck === 'scope' && !review) return result
  const artifact = await persistImmutableJsonArtifact(
    state,
    'artifacts/' + randomUUID() + '-project-changes.json',
    {
      ...result,
      snapshot,
      changeCheck: obligation.changeCheck,
      paths: obligation.paths,
    }
  )
  result.artifacts.push(artifact)
  return result
}
