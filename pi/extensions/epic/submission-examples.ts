import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
import type { SubmissionContract } from './submission-session.ts'
import { submittedField } from './submission-diagnostics.ts'

/** Preserve supplied dispositions when coverage can be fixed by dropping extra IDs. */
export function reconciliationExample(
  ids: string[],
  entries: { id: string }[],
  template: (id: string) => object
) {
  const relevant = entries.filter((entry) => ids.includes(entry.id))
  const present = new Set(relevant.map((entry) => entry.id))
  if (present.size === relevant.length && present.size === ids.length)
    return { example: relevant }
  return { template: ids.map(template) }
}

/** Only concrete replacements can enter a complete example. A template is never a verdict. */
export function correctedSubmission<T>(
  contract: SubmissionContract<T>,
  args: unknown,
  issues: PlanValidationIssue[]
) {
  if (!issues.length || issues.some((issue) => issue.example === undefined))
    return
  const candidate = structuredClone(args)
  for (const { path, example } of issues) {
    const field = /(?:^|\.)(\w+)$/.exec(path)
    if (!field) return
    const parent =
      field.index === 0
        ? candidate
        : submittedField(candidate, path.slice(0, field.index))
    if (
      !parent ||
      typeof parent !== 'object' ||
      !Object.hasOwn(parent, field[1])
    )
      return
    Reflect.set(parent, field[1], structuredClone(example))
  }
  // Large submissions still receive individual field examples.
  if (JSON.stringify(candidate).length > 4096) return
  try {
    contract.validate(candidate)
    return candidate
  } catch (error) {
    if (!(error instanceof PlanValidationError)) throw error
  }
}
