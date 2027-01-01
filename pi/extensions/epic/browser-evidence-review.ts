import { PlanValidationError, type PlanValidationIssue } from './plan-validation-error.ts'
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
  const issues = inspectionIssues(assessment, ids, targets)
  if (issues.length) throw new PlanValidationError(issues)
  validateReviewResult(assessment.result)
  return assessment
}

export function inspectionIssues(
  assessment: Pick<BrowserEvidenceAssessment, 'inspectedObligationIds' | 'caseInspections'>,
  ids: string[],
  targets: InspectionTarget[]
): PlanValidationIssue[] {
  const issues: PlanValidationIssue[] = []
  const inspected = new Set<string>()
  for (const [index, id] of assessment.inspectedObligationIds.entries()) {
    const problem = !ids.includes(id) ? 'Unknown' : inspected.has(id) ? 'Duplicate' : undefined
    if (problem)
      issues.push({
        path: `inspectedObligationIds[${index}]`, code: problem === 'Unknown' ? 'unknown_obligation' : 'duplicate_obligation',
        expected: JSON.stringify(ids), correction: 'List each inspected obligation once.',
        message: `${problem} inspected obligation ID ${JSON.stringify(id)}. Valid IDs are ${JSON.stringify(ids)}. List each inspected obligation once.`,
      })
    inspected.add(id)
  }
  const seen = new Set<string>()
  const submitted = new Set(assessment.caseInspections.map(item => JSON.stringify([item.obligationId, item.caseId])))
  const unused = targets.filter(t => !submitted.has(JSON.stringify([t.obligationId, t.caseId])))
  for (const [index, { obligationId, caseId }] of assessment.caseInspections.entries()) {
    const key = JSON.stringify([obligationId, caseId])
    const path = `caseInspections[${index}]`
    const problem = seen.has(key) ? 'Duplicate' :
      !targets.some(t => t.obligationId === obligationId && t.caseId === caseId) ? 'Unknown' : undefined
    if (problem) {
      const pair = unused.find(t => t.obligationId === obligationId) ?? unused[0]
      issues.push({ path, code: problem === 'Duplicate' ? 'duplicate_case' : 'unknown_case',
        ...(pair && { template: { ...pair, status: '<supported or disputed>', reasoning: '<cite your inspection>' } }),
        received: [obligationId, caseId], expected: 'a unique requested obligation and case pair',
        correction: caseInstructions(targets), message: `${problem} browser case inspection ${key}. ${caseInstructions(targets)}` })
    } else if (!inspected.has(obligationId))
      issues.push({ path: path + '.obligationId', code: 'uninspected_obligation',
        message: `Case inspection ${key} requires ${JSON.stringify(obligationId)} in inspectedObligationIds.` })
    seen.add(key)
  }
  return issues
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
