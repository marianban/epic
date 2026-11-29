import { renderPrompt } from './prompt-template.ts'
import type { VerificationPlan } from './verification-types.ts'

export function browserVerificationPrompt(
  plan: VerificationPlan,
  errors: string[]
): string {
  return renderPrompt('verifier', {
    verificationPlan: JSON.stringify(plan),
    validationErrors: JSON.stringify(errors),
  })
}
