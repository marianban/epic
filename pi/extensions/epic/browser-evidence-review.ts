import type { CaseInspection } from './browser-case-review.ts'
import { renderPrompt } from './prompt-template.ts'
import { validateReviewResult } from './review-validation.ts'
import type { ReviewResult } from './types.ts'
import type { VerificationCycle } from './verification-types.ts'

export type SemanticAssessment =
  { result: ReviewResult } | BrowserEvidenceAssessment

export interface BrowserEvidenceAssessment {
  result: ReviewResult
  caseInspections: CaseInspection[]
  inspectedObligationIds: string[]
  limitations: string[]
}

export function browserEvidenceReviewInstructions(
  cycle: VerificationCycle,
  mode: 'focused' | 'combined'
): string {
  return renderPrompt('sections/browser-evidence-review', {
    scope: mode === 'focused'
      ? 'Focus this independent review on the replacement browser evidence and related defects.'
      : 'Include the semantic review as result in the same submission.',
    obligationIds: browserObligationIds(cycle).join(', '),
    caseInstructions: caseInstructions(inspectionTargets(cycle)),
  })
}

export function browserObligationIds(cycle: VerificationCycle) {
  return cycle.evidence
    .filter((e) => e.method === 'agent_browser' && e.conclusion)
    .map((e) => e.obligationId)
}

export function needsBrowserInspection(cycle: VerificationCycle) {
  return (
    browserObligationIds(cycle).length > 0 &&
    (cycle.kind === 'targeted' ||
      cycle.evidence.some((e) => e.conclusion?.caseResults))
  )
}

export type InspectionTarget = Pick<CaseInspection, 'obligationId' | 'caseId'>

export function inspectionTargets(
  cycle: VerificationCycle
): InspectionTarget[] {
  const ids = browserObligationIds(cycle)
  return (cycle.plan?.obligations ?? []).flatMap((o) =>
    ids.includes(o.id) && o.specification
      ? o.specification.cases.map((item) => ({
          obligationId: o.id,
          caseId: item.id,
        }))
      : []
  )
}

function caseInstructions(targets: InspectionTarget[]): string {
  return targets.length
    ? `Use only these exact obligationId and caseId pairs in caseInspections. Submit each pair at most once. Valid pairs are ${JSON.stringify(targets)}.`
    : 'There are no structured cases. Return caseInspections: []. Record inspected obligations in inspectedObligationIds.'
}

export function validateBrowserEvidenceAssessment(
  value: unknown,
  cycle: VerificationCycle
): BrowserEvidenceAssessment {
  return validateBrowserInspection(
    value,
    browserObligationIds(cycle),
    inspectionTargets(cycle)
  )
}

export function validateBrowserInspection(
  value: unknown,
  ids: string[],
  targets: InspectionTarget[]
) {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid browser evidence assessment.')
  const assessment = value as BrowserEvidenceAssessment
  if (
    !Array.isArray(assessment.inspectedObligationIds) ||
    !Array.isArray(assessment.caseInspections) ||
    assessment.caseInspections.some(
      (item) =>
        !item ||
        !['supported', 'disputed'].includes(item.status) ||
        typeof item.reasoning !== 'string' ||
        !item.reasoning.trim()
    ) ||
    !Array.isArray(assessment.limitations) ||
    assessment.limitations.some((s) => typeof s !== 'string' || !s.trim())
  )
    throw new Error(
      'Invalid browser evidence inspection coverage or limitations.'
    )
  const inspected = new Set<string>()
  for (const id of assessment.inspectedObligationIds) {
    const problem = !ids.includes(id) ? 'Unknown' : inspected.has(id) ? 'Duplicate' : undefined
    if (problem)
      throw new Error(`${problem} inspected obligation ID ${JSON.stringify(id)}. Valid IDs are ${JSON.stringify(ids)}. List each inspected obligation once.`)
    inspected.add(id)
  }
  const seen = new Set<string>()
  for (const { obligationId, caseId } of assessment.caseInspections) {
    const key = JSON.stringify([obligationId, caseId])
    if (seen.has(key))
      throw new Error(`Duplicate browser case inspection ${key}. ${caseInstructions(targets)}`)
    if (!targets.some(t => t.obligationId === obligationId && t.caseId === caseId))
      throw new Error(`Unknown browser case inspection ${key}. ${caseInstructions(targets)}`)
    if (!inspected.has(obligationId))
      throw new Error(`Case inspection ${key} requires ${JSON.stringify(obligationId)} in inspectedObligationIds.`)
    seen.add(key)
  }
  validateReviewResult(assessment.result)
  return assessment
}

export function recordBrowserInspection(
  cycle: VerificationCycle,
  assessment: BrowserEvidenceAssessment,
  result: ReviewResult
) {
  const obligationIds = browserObligationIds(cycle)
  cycle.evidenceReviews.push({
    identity: cycle.identity,
    obligationIds: assessment.inspectedObligationIds,
    result,
    caseInspections: assessment.caseInspections,
    limitations: assessment.limitations,
  })
  for (const { obligationId, caseId } of inspectionTargets(cycle)) {
    const inspection = assessment.caseInspections.find(
      (i) => i.obligationId === obligationId && i.caseId === caseId
    )
    if (inspection?.status !== 'supported')
      cycle.problems.push({
        stage: 'evidence_review',
        obligationIds: [obligationId],
        message:
          obligationId +
          ' case ' +
          caseId +
          ': ' +
          (inspection?.reasoning ?? 'missing independent inspection'),
      })
  }
  const missing = obligationIds.filter(
    (id) => !assessment.inspectedObligationIds.includes(id)
  )
  if (missing.length || assessment.limitations.length)
    cycle.problems.push({
      stage: 'evidence_review',
      obligationIds: missing.length ? missing : obligationIds,
      message: `Browser evidence review incomplete: ${assessment.limitations.join('; ') || `uninspected obligations ${missing.join(', ')}`}`,
    })
}
