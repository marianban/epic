import {
  compile,
  str,
  type Validator,
  type Schema,
} from '@earendil-works/pi-schema'
import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
import type { SubmissionContract } from './submission-session.ts'
export const text = str({ pattern: '\\S' })
export function contract<T>(
  options: Omit<
    SubmissionContract<T>,
    'validate' | 'acknowledgement' | 'schema'
  > & {
    schema: Schema<T>
    validate(value: T): void
    independentIssues?(value: unknown): PlanValidationIssue[]
  }
): SubmissionContract<T> {
  const validator = compile(options.schema)
  return {
    ...options,
    acknowledgement: () => ({ kind: options.toolName }),
    validate(value) {
      if (!validator.check(value))
        throw new PlanValidationError([
          ...schemaIssues(validator, value),
          ...(options.independentIssues?.(value) ?? []),
        ])
      options.validate(value)
      return value
    },
  }
}

export function schemaIssues<T>(
  validator: Validator<T>,
  value: unknown
): PlanValidationIssue[] {
  return validator.errors(value).map((error) => ({
    path:
      error.path
        .slice(1)
        .replaceAll('/', '.')
        .replace(/\.(\d+)(?=\.|$)/g, '[$1]') || '$',
    code: error.keyword,
    message: error.message,
  }))
}
