import { randomUUID } from 'node:crypto'
import { persistImmutableJsonArtifact } from './persistence.ts'
import { sourceReviewContract } from './source-review-submission.ts'
import { bindSourceRange } from './source-path.ts'
import { redactSecrets } from './tools.ts'
import type { EpicDomainState } from './types.ts'
import type {
  AcceptanceEvidence,
  VerificationCycle,
  VerificationObligation,
  VerificationPlan,
  VerificationOperation,
} from './verification-types.ts'

export interface SourceRequest {
  identity: string
  attempt: number
  candidateRevision: number
  fileHints?: VerificationPlan['fileHints']
  obligations: VerificationObligation[]
}
export type SourceReviewer = (
  state: EpicDomainState,
  request: SourceRequest,
  operation: VerificationOperation
) => Promise<unknown>

export async function collectSourceReview(
  state: EpicDomainState,
  cycle: VerificationCycle,
  operation: VerificationOperation,
  review: SourceReviewer,
  retry: <T>(work: () => Promise<T>) => Promise<T>
) {
  const obligations = cycle.plan?.obligations.filter(
    (o) => o.method === 'source_review'
  )
  if (!obligations?.length) return
  const { identity, attempt, candidateRevision } = cycle
  const ids = obligations.map((o) => o.id)
  const root = state.repositoryRoot
  try {
    const evidence = await retry(async () => {
      operation.remainingMs()
      const raw = await review(
        state,
        { identity, attempt, candidateRevision, obligations, fileHints: cycle.plan?.fileHints },
        operation
      )
      operation.signal.throwIfAborted()
      operation.remainingMs()
      const { results } = sourceReviewContract(root, ids).validate(raw)
      const entries = obligations.map((o): AcceptanceEvidence => {
        const result = results.find((r) => r.obligationId === o.id)
        if (!result) throw new Error('Missing source result for ' + o.id)
        const references = (result.references ?? []).map((ref) =>
          bindSourceRange(root, ref)
        )
        const locations = references.map(
          (r) => r.path + ':' + r.startLine + '-' + r.endLine
        )
        return {
          obligationId: o.id,
          criterionId: o.criterionId,
          expected: o.expected,
          method: o.method,
          identity,
          attempt,
          outcome: result.outcome,
          artifacts: [],
          ...(result.outcome === 'inconclusive' ? { gap: 'inconclusive' } : {}),
          actual: [redactSecrets(result.explanation), ...locations].join('\n'),
          source: {
            explanation: redactSecrets(result.explanation),
            candidateRevision,
            references,
          },
        }
      })
      const artifact = await persistImmutableJsonArtifact(
        state,
        'artifacts/' + randomUUID() + '-source-review.json',
        { identity, attempt, candidateRevision, entries }
      )
      operation.remainingMs()
      return entries.map((e) => ({ ...e, artifacts: [artifact] }))
    })
    cycle.evidence.push(...evidence)
  } catch (error) {
    const message = redactSecrets(
      error instanceof Error ? error.message : String(error)
    )
    cycle.problems.push({
      stage: 'obligation',
      obligationIds: ids,
      message: 'Source review failed: ' + message,
    })
    for (const o of obligations)
      cycle.evidence.push({
        obligationId: o.id,
        criterionId: o.criterionId,
        expected: o.expected,
        method: o.method,
        identity,
        attempt,
        artifacts: [],
        outcome: 'inconclusive',
        actual: 'Source review failed: ' + message,
        gap: operation.signal.aborted ? 'not_attempted' : 'blocked',
      })
  }
}
