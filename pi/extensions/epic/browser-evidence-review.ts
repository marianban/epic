import { renderPrompt } from './prompt-template.ts'
import { validateReviewResult } from './review-validation.ts'
import type { ReviewResult } from './types.ts'
import type { VerificationCycle } from './verification-types.ts'

export interface BrowserEvidenceAssessment {
  result: ReviewResult
  inspectedObligationIds: string[]
  limitations: string[]
}

export function browserEvidenceReviewInstructions(
  cycle: VerificationCycle
): string {
  return renderPrompt('sections/browser-evidence-review', {
    obligationIds: browserObligationIds(cycle).join(', '),
  })
}

export function browserObligationIds(cycle:VerificationCycle){
 return cycle.evidence.filter(e=>e.method==='agent_browser'&&e.conclusion).map(e=>e.obligationId)
}

export function validateBrowserEvidenceAssessment(
  value: unknown,
  cycle: VerificationCycle
): BrowserEvidenceAssessment {
  return validateBrowserInspection(value,browserObligationIds(cycle))
}

export function validateBrowserInspection(value:unknown,ids:string[]){
  if (!value || typeof value !== 'object')
    throw new Error('Invalid browser evidence assessment.')
  const assessment = value as BrowserEvidenceAssessment
  if (
    !Array.isArray(assessment.inspectedObligationIds) ||
    assessment.inspectedObligationIds.some((id) => !ids.includes(id)) ||
    new Set(assessment.inspectedObligationIds).size !==
      assessment.inspectedObligationIds.length ||
    !Array.isArray(assessment.limitations) ||
    assessment.limitations.some((s) => typeof s !== 'string' || !s.trim())
  )
    throw new Error(
      'Invalid browser evidence inspection coverage or limitations.'
    )
  validateReviewResult(assessment.result)
  return assessment
}
