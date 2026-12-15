import { win32 } from 'node:path'
import { PlanValidationError, type PlanValidationIssue } from './plan-validation-error.ts'
import {
  arr,
  lit,
  obj,
  oneOf,
  opt,
  union,
  type Static,
} from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { renderPlan } from './plan-renderer.ts'
import {
  validatePlanCompleteness,
  validatePlanRevision,
  extractReviewInstructions,
} from './plan-review.ts'

const list = arr(text)
const required = arr(text, { minItems: 1 })
const implementationPlan = obj({
  objective: text,
  scope: obj({ read: list, modify: list, create: list, delete: list }),
  repositoryFindings: list,
  proposedDesign: required,
  implementationSteps: required,
  acceptanceCriteria: required,
  verification: required,
  risks: list,
  openQuestions: list,
  revisionLog: required,
})
const ready = obj({ status: lit('ready'), plan: implementationPlan })
const questions = arr(obj({ question: text, reason: text }), { minItems: 1 })
const request = obj({ status: lit('needs_more_context'), questions })
const outcomes = union([ready, request])
export type ImplementationPlan = Static<typeof implementationPlan>
export type PlannerResult = Static<typeof outcomes>
export type PlanContext =
  | { mode: 'draft'; scoutRound: number; maxScoutRounds: number }
  | { mode: 'revision'; current: string }

function validateScope(scope: ImplementationPlan['scope']) {
  const issues: PlanValidationIssue[] = []
  for (const [section, entries] of Object.entries(scope)) {
    entries.forEach((entry, index) => {
      const path = entry.trim().replace(/^`|`$/g, '').trim()
      if (win32.isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
        issues.push({
          path: `plan.scope.${section}[${index}]`,
          code: 'invalid_scope_path',
          message: 'Use a repository-relative path without parent traversal (..).',
        })
      }
    })
  }
  if (issues.length) throw new PlanValidationError(issues)
}

export function planContract(context: PlanContext) {
  const discovery =
    context.mode === 'draft' && context.scoutRound < context.maxScoutRounds
  const submission = contract<PlannerResult>({
    toolName: 'submit_plan',
    description: discovery
      ? 'Submit the complete plan or ask focused questions about missing repository evidence.'
      : 'Submit a complete ready plan. Further discovery is unavailable.',
    schema: discovery ? outcomes : ready,
    maxSubmissions: 3,
    constrainedSampling: false,
    validate(result) {
      if (result.status === 'needs_more_context') return
      validateScope(result.plan.scope)
      const markdown = renderPlan(result.plan)
      if (context.mode === 'revision') {
        validatePlanRevision(
          context.current,
          markdown,
          extractReviewInstructions(context.current)
        )
      } else {
        const validation = validatePlanCompleteness(markdown)
        if (!validation.valid) throw new Error(validation.errors.join(' '))
      }
    },
  })
  // Present object parameters to providers. Both processes enforce the tagged union above.
  return discovery
    ? {
        ...submission,
        schema: obj({
          status: oneOf(['ready', 'needs_more_context']),
          plan: opt(implementationPlan),
          questions: opt(questions),
        }),
      }
    : submission
}
