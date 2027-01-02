import { compile, type Validator } from '@earendil-works/pi-schema'
import {
  browserStepSchema,
  verificationPlanSchema,
} from './verification-contract.ts'
import type {
  ApprovedCriterion,
  BrowserStep,
  VerificationPlan,
} from './verification-contract.ts'
import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
import {
  browserStepSemanticIssues,
  planSemanticIssues,
} from './verification-plan-semantics.ts'
export {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
export { scenarioPlanningPrompt } from './acceptance-planning-prompt.ts'

const planValidator = compile(verificationPlanSchema)
const stepValidator = compile(browserStepSchema)

function reject(path: string, code: string, message: string): never {
  throw new PlanValidationError([{ path, code, message }])
}

function fieldPath(pointer: string, prefix: string): string {
  return pointer
    .split('/')
    .slice(1)
    .reduce((path, part) => {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
      return /^\d+$/.test(key)
        ? `${path}[${key}]`
        : `${path ? `${path}.` : ''}${key}`
    }, prefix)
}

function shapeIssues<T>(
  validator: Validator<T>,
  value: unknown,
  prefix: string
): PlanValidationIssue[] {
  if (validator.check(value)) return []
  return validator.errors(value).map((error) => ({
    path: fieldPath(error.path, prefix) || '$',
    code:
      error.keyword === 'anyOf' && error.path.endsWith('/action')
        ? 'unknown_action'
        : error.keyword,
    message: error.message,
  }))
}

function fieldUsable(issues: PlanValidationIssue[]): (path: string) => boolean {
  const inside = (path: string, parent: string) =>
    parent === '$' ||
    path === parent ||
    path.startsWith(`${parent}.`) ||
    path.startsWith(`${parent}[`)
  return (path) =>
    !issues.some(
      (issue) => inside(path, issue.path) || inside(issue.path, path)
    )
}

export function parseVerificationPlan(output: string): unknown {
  try {
    return JSON.parse(output.trim()) as unknown
  } catch (error) {
    reject(
      '$',
      'invalid_json',
      `expected a single JSON object; received invalid JSON (${error instanceof Error ? error.message : String(error)}). Output: ${output.slice(0, 2_000)}`
    )
  }
}

export function validateBrowserStep(
  value: unknown,
  path: string
): asserts value is BrowserStep {
  const schemaIssues = shapeIssues(stepValidator, value, path)
  const issues = [
    ...schemaIssues,
    ...browserStepSemanticIssues(value, path, fieldUsable(schemaIssues), true),
  ]
  if (!stepValidator.check(value) || issues.length)
    throw new PlanValidationError(issues)
}

function validatePlan(
  value: unknown,
  criteria: ApprovedCriterion[],
  criterionVersion: number,
  scenarioVersion: number | undefined,
  requireCoverage: boolean
): VerificationPlan {
  const schemaIssues = shapeIssues(planValidator, value, '')
  const issues = [
    ...schemaIssues,
    ...planSemanticIssues(
      value,
      criteria,
      criterionVersion,
      scenarioVersion,
      requireCoverage,
      fieldUsable(schemaIssues)
    ),
  ]
  if (!planValidator.check(value) || issues.length) {
    // Keep field paths machine-readable even when the planner reorders checks.
    if (
      value &&
      typeof value === 'object' &&
      'obligations' in value &&
      Array.isArray(value.obligations)
    ) {
      for (const issue of issues) {
        const match = /^obligations\[(\d+)\]\./.exec(issue.path)
        if (!match) continue
        const id = value.obligations[Number(match[1])]?.id
        if (typeof id === 'string' && id.trim())
          issue.message = `Check ${id}: ${issue.message}`
      }
    }
    throw new PlanValidationError(issues)
  }
  return value
}

export function validateVerificationPlan(
  value: unknown,
  criteria: ApprovedCriterion[],
  criterionVersion: number
): VerificationPlan {
  return validatePlan(value, criteria, criterionVersion, undefined, true)
}

export function validateSubmittedPlan(
  value: unknown,
  criteria: ApprovedCriterion[],
  criterionVersion: number,
  scenarioVersion: number
): VerificationPlan {
  return validatePlan(value, criteria, criterionVersion, scenarioVersion, true)
}

export function validateDraft(
  value: unknown,
  context: {
    criteria: ApprovedCriterion[]
    criterionVersion: number
    scenarioVersion: number
  }
): VerificationPlan {
  return validatePlan(
    value,
    context.criteria,
    context.criterionVersion,
    context.scenarioVersion,
    false
  )
}
