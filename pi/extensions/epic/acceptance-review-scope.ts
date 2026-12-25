import { isDeepStrictEqual } from 'node:util'
import type { VerificationPlan } from './verification-types.ts'
import type { AcceptanceReview } from './acceptance-review-submission.ts'

export interface ReviewedCandidate {
  plan: VerificationPlan
  review: AcceptanceReview
}

export type ReviewScope =
  | { mode: 'initial'; ids: string[] }
  | {
      mode: 'revision'
      ids: string[]
      requiredIds: string[]
      removedIds: string[]
      openIds: string[]
      resolvedIds: string[]
    }

export function reviewScope(
  plan: VerificationPlan,
  previous: ReviewedCandidate | undefined,
  resolvedIds: string[]
): ReviewScope {
  const ids = plan.obligations.map((o) => o.id)
  if (!previous) return { mode: 'initial', ids }

  const before = new Map(previous.plan.obligations.map((o) => [o.id, o]))
  const current = new Map(plan.obligations.map((o) => [o.id, o]))
  // A deleted or reassigned check can leave a gap in its original criterion.
  const removed = previous.plan.obligations.filter(
    (o) => current.get(o.id)?.criterionId !== o.criterionId
  )
  const affected = new Set(removed.map((o) => o.criterionId))
  const open = previous.review.findings
  const targets = new Set(open.map((f) => f.obligationId))
  const requiredIds = plan.obligations
    .filter(
      (o) =>
        targets.has(o.id) ||
        affected.has(o.criterionId) ||
        !isDeepStrictEqual(o, before.get(o.id))
    )
    .map((o) => o.id)
  return {
    mode: 'revision',
    ids,
    requiredIds,
    removedIds: removed.map((o) => o.id),
    openIds: open.map((f) => f.id),
    resolvedIds,
  }
}

export interface ReviewHistory {
  revision: number
  previous: ReviewedCandidate | undefined
  resolved: {
    id: string
    problem: string
    obligationId: string
    resolution: string
  }[]
}

export function nextReviewHistory(
  history: ReviewHistory,
  candidate: ReviewedCandidate
): ReviewHistory {
  const { findings, reconciliation } = candidate.review
  const resolved = history.resolved.filter(
    (item) => !findings.some((f) => f.id === item.id)
  )
  for (const { id, disposition, evidence } of reconciliation) {
    if (disposition !== 'resolved') continue
    const prior = history.previous?.review.findings.find((f) => f.id === id)
    if (!prior) throw new Error('Missing prior verification finding ' + id)
    resolved.push({
      id,
      problem: prior.problem,
      obligationId: prior.obligationId,
      resolution: evidence,
    })
  }
  return { revision: history.revision + 1, previous: candidate, resolved }
}
