import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { submittedField } from './submission-diagnostics.ts'
import type { PlanValidationIssue } from './plan-validation-error.ts'

interface Rejection {
  args: unknown
  issues: PlanValidationIssue[]
}

function fingerprint(args: unknown) {
  // JSON object order is immaterial. Array order and full, untruncated field values matter.
  const json = JSON.stringify([args], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]])
        )
      : value
  )
  return createHash('sha256').update(json).digest('hex')
}

export interface SubmissionRepeat {
  kind: 'identical_submission' | 'unchanged_fields'
  previousAttempt: number
  paths: string[]
  guidance: string
}

export class RejectedSubmissions {
  private readonly attempts = new Map<string, number>()

  remember(args: unknown, attempt: number) {
    this.attempts.set(fingerprint(args), attempt)
  }

  compare(
    current: Rejection,
    previous: Rejection | undefined,
    previousAttempt: number
  ): SubmissionRepeat | undefined {
    if (!previous) return
    const identical = this.attempts.get(fingerprint(current.args))
    const previousCodes = new Set(
      previous.issues.map((issue) => JSON.stringify([issue.path, issue.code]))
    )
    const paths = new Set<string>()
    for (const { path, code } of current.issues) {
      if (
        identical ||
        (path !== '$' &&
          previousCodes.has(JSON.stringify([path, code])) &&
          isDeepStrictEqual(
            submittedField(previous.args, path),
            submittedField(current.args, path)
          ))
      )
        paths.add(path)
    }
    if (!paths.size) return
    return {
      kind: identical ? 'identical_submission' : 'unchanged_fields',
      previousAttempt: identical ?? previousAttempt,
      paths: [...paths],
      guidance:
        (identical
          ? 'These arguments already failed validation.'
          : 'You changed other fields but left these rejected values unchanged.') +
        ' Review the listed fields before resubmitting. Verify examples against your evidence and fill in templates yourself.',
    }
  }
}
