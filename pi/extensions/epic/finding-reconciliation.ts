import { renderPrompt } from './prompt-template.ts'
import type { ReviewResult } from './types.ts'
import type { FindingReviewContext, FindingReviewRecord, RegisteredFinding } from './verification-types.ts'
import { validateReviewResult } from './review-validation.ts'

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const localId = (id: string) => /^new:[1-9]\d*$/.test(id)

export function findingReviewContext(findings: RegisteredFinding[], targetId: string | undefined): FindingReviewContext {
  const resolved = findings.filter(f => f.status === 'resolved')
  return structuredClone({ findings: findings.filter(f => f.status === 'open'), targetId,
    ...(resolved.length ? { resolved } : {}) })
}

export function findingReviewInstructions(context: FindingReviewContext): string {
  return renderPrompt('sections/finding-reconciliation', {
    findingContext: JSON.stringify(context),
  })
}

export function validateReconciliation(
  registry: RegisteredFinding[],
  context: FindingReviewContext,
  value: unknown,
  allowLocalIds: boolean
) {
  const result = validateReviewResult(value)
  const open = new Map(context.findings.map((f) => [f.id, f]))
  if (
    open.size !== context.findings.length ||
    context.findings.some((f) => f.status !== 'open')
  )
    throw new Error('Invalid finding review context.')
  const active = registry.filter((f) => f.status === 'open')
  if (JSON.stringify(active) !== JSON.stringify(context.findings))
    throw new Error('Stale finding review context.')
  const feedback = new Map<string, ReviewResult['findings'][number]>()
  for (const finding of result.findings) {
    if (feedback.has(finding.id))
      throw new Error(`Repeated finding ID ${finding.id}. Use each ID once in findings.`)
    feedback.set(finding.id, finding)
  }
  const dispositions = new Map(result.reconciliation.map((d) => [d?.id, d]))
  const missing = [...open.keys()].filter(id => !dispositions.has(id))
  const extra = [...dispositions.keys()].filter(id => !open.has(id))
  if (missing.length || extra.length) {
    const details = extra.map(id => {
      const status = registry.find(f => f.id === id)?.status
      return id + (status ? ' (already ' + status + ')' : localId(id) ? ' (new finding)' : ' (unknown)')
    })
    throw new Error([
      `Expected ${open.size} dispositions in reconciliation, received ${dispositions.size}.`,
      missing.length && 'Add exactly one disposition for each missing open ID: ' + missing.join(', ') + '.',
      extra.length && 'Remove from reconciliation: ' + details.join(', ') + '.',
      !open.size && 'Submit "reconciliation": [].',
    ].filter(Boolean).join(' '))
  }
  for (const [id, d] of dispositions) {
    if ((d.disposition === 'open') !== feedback.has(id))
      throw new Error(d.disposition === 'open'
        ? `Add updated feedback for open ID ${id} to findings.`
        : `Remove ${id} from findings because its disposition is ${d.disposition}.`)
    if ((id === context.targetId || context.additionalTargets?.includes(id)) && d.disposition === 'not_assessed')
      throw new Error(`Focused target ${id} requires assessment. Choose open, resolved or superseded instead of not_assessed.`)
  }
  if (context.targetId && !open.has(context.targetId))
    throw new Error('Unknown semantic repair target.')
  const resolved = new Set(context.resolved?.map(f => f.id))
  if (context.resolved && JSON.stringify(context.resolved) !== JSON.stringify(registry.filter(f => f.status === 'resolved')))
    throw new Error('Stale resolved finding context.')
  const eligible = new Set(context.repairCandidates)
  for (const finding of feedback.values()) {
    if (finding.severity !== 'suggestion') eligible.add('review:' + finding.id)
    if (resolved.has(finding.id)) {
      if (!nonEmpty(finding.reopenEvidence))
        throw new Error('Reopening requires changed inputs or new evidence.')
    } else if (finding.reopenEvidence !== undefined)
      throw new Error('Only resolved findings can be reopened.')
  }
  const used = new Set<string>()
  for (const [index, group] of (result.repairGroups ?? []).entries()) {
    const path = `repairGroups[${index}]`
    if (!Array.isArray(group.ids) || group.ids.length < 2)
      throw new Error(`${path}.ids requires at least two distinct current actionable IDs. Omit single-item groups.`)
    for (const field of ['rationale', 'constraints'] as const)
      if (!nonEmpty(group[field])) throw new Error(`Provide non-empty ${path}.${field}.`)
    for (const id of group.ids) {
      if (used.has(id)) throw new Error(`${path}.ids repeats ${id}. Use each ID once across all repair groups.`)
      if (!eligible.has(id))
        throw new Error(`${path}.ids contains invalid ID ${id}. Choose distinct current actionable IDs from ${JSON.stringify([...eligible])} or omit the group.`)
      eligible.delete(id)
      used.add(id)
    }
  }
  for (const id of feedback.keys()) {
    if (
      !open.has(id) && !resolved.has(id) &&
      (registry.some((f) => f.id === id) ||
        (allowLocalIds && !localId(id)) ||
        (!allowLocalIds && localId(id)))
    )
      throw new Error('New finding requires a fresh response-local ID.')
  }
  for (const d of dispositions.values()) {
    if (d.disposition !== 'superseded') continue
    const canonical = d.canonicalId as string
    if (
      canonical === d.id ||
      !(
        feedback.has(canonical) ||
        dispositions.get(canonical)?.disposition === 'not_assessed'
      )
    )
      throw new Error(
        'Supersession must reference a canonical open finding, without cycles or chains.'
      )
  }
  return { result, open, feedback }
}

/** Pure transition: validate everything before assigning IDs or changing persisted state. */
export function reconcileFindings(
  registry: RegisteredFinding[],
  context: FindingReviewContext,
  value: unknown,
  reviewId: string,
  createFindingId: () => string,
  allowLocalIds: boolean
): { result: ReviewResult; findings: RegisteredFinding[] } {
  const { result, open, feedback } = validateReconciliation(
    registry,
    context,
    value,
    allowLocalIds
  )
  const mapping = new Map<string, string>()
  const used = new Set(registry.map((f) => f.id))
  for (const id of feedback.keys()) {
    if (open.has(id) || context.resolved?.some(f => f.id === id)) continue
    const assigned = allowLocalIds ? createFindingId() : id
    if (!nonEmpty(assigned) || localId(assigned) || used.has(assigned))
      throw new Error(
        'Finding ID generator returned an invalid or repeated ID.'
      )
    used.add(assigned)
    mapping.set(id, assigned)
  }
  const normalized: ReviewResult = {
    ...structuredClone(result),
    ...(result.repairGroups && { repairGroups: result.repairGroups.map(group => ({
      ...group, ids: group.ids.map(id => id.startsWith('review:') ? 'review:' + (mapping.get(id.slice(7)) ?? id.slice(7)) : id)
    })) }),
    findings: result.findings.map(f => ({ ...structuredClone(f), id: mapping.get(f.id) ?? f.id })),
    reconciliation: result.reconciliation.map(d => ({ ...d, ...(d.canonicalId ? { canonicalId: mapping.get(d.canonicalId) ?? d.canonicalId } : {}) })),
  }
  const findings = structuredClone(registry)
  for (const d of normalized.reconciliation) {
    const entry = findings.find(f => f.id === d.id)
    if (!entry) throw new Error('Reconciled finding disappeared.')
    if (d.disposition === 'not_assessed') continue
    entry.latestReviewId = reviewId
    if (d.disposition === 'open') {
      const updated = normalized.findings.find(f => f.id === d.id)
      if (!updated) throw new Error('Open finding feedback disappeared.')
      entry.feedback = updated
    } else {
      entry.status = d.disposition
      if (d.disposition === 'superseded') entry.canonicalId = d.canonicalId
    }
  }
  for (const finding of normalized.findings) {
    const previous = findings.find(f => f.id === finding.id)
    if (previous?.status === 'resolved') {
      previous.status = 'open'
      previous.latestReviewId = reviewId
      previous.feedback = finding
    } else if (!open.has(finding.id)) findings.push({ id: finding.id, feedback: finding, status: 'open', originatingReviewId: reviewId, latestReviewId: reviewId })
  }
  // Keep aliases pointing directly to the surviving canonical finding when it is merged later.
  for (const entry of findings) {
    if (entry.status !== 'superseded') continue
    const seen = new Set([entry.id])
    let canonical = findings.find(f => f.id === entry.canonicalId)
    while (canonical?.status === 'superseded') {
      if (seen.has(canonical.id)) throw new Error('Cyclic finding supersession.')
      seen.add(canonical.id)
      const canonicalId = canonical.canonicalId
      canonical = findings.find(f => f.id === canonicalId)
    }
    if (!canonical) throw new Error('Missing canonical finding.')
    entry.canonicalId = canonical.id
  }
  return { result: normalized, findings }
}

export function validateFindingHistory(findings: RegisteredFinding[], reviews: FindingReviewRecord[]): void {
  if (!Array.isArray(findings) || !Array.isArray(reviews)) throw new Error('Invalid persisted finding registry.')
  let replay: RegisteredFinding[] = []
  const ids = new Set<string>()
  for (const review of reviews) {
    if (!review || !nonEmpty(review.id) || ids.has(review.id) || !nonEmpty(review.cycleId) ||
        !['semantic', 'evidence'].includes(review.kind) || !review.context || !Array.isArray(review.context.findings))
      throw new Error('Invalid persisted finding review.')
    ids.add(review.id)
    replay = reconcileFindings(replay, review.context, review.result, review.id, () => { throw new Error('Persisted findings cannot use local IDs.') }, false).findings
  }
  if (JSON.stringify(replay) !== JSON.stringify(findings)) throw new Error('Persisted finding registry does not match review history.')
}
