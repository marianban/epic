import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'

export function submittedField(args: unknown, path: string) {
  let value = args
  for (const part of path === '$' ? [] : (path.match(/[^.[\]]+/g) ?? [])) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part))
      return undefined
    value = Reflect.get(value, part)
  }
  return value
}

function receivedAt(args: unknown, path: string) {
  const value = submittedField(args, path)
  // Avoid copying whole submissions, source bodies or arbitrary nested objects into diagnostics.
  if (Array.isArray(value)) return 'array of length ' + value.length
  if (value && typeof value === 'object') return '<object>'
  if (typeof value === 'string' && value.length > 160)
    return value.slice(0, 160) + '…'
  return value === undefined ? '<missing>' : value
}

function guidance({ code, message }: PlanValidationIssue) {
  switch (code) {
    case 'required':
      return ['a required field', 'Supply this field using the tool schema.']
    case 'additionalProperties':
      return ['no extra field', 'Remove this field.']
    case 'uniqueItems':
      return ['unique entries', 'Remove duplicate entries.']
    case 'missing_evidence':
      return ['current evidence for the resolution', message]
    case 'missing_canonical':
      return ['an open canonical finding ID', message]
    case 'unexpected_canonical':
      return ['no canonicalId', message]
    case 'missing_reopen_evidence':
      return [
        'changed inputs or new evidence',
        'Explain the regression in reopenEvidence.',
      ]
    case 'unexpected_reopen_evidence':
      return ['no reopenEvidence', message]
    case 'unassessed_target':
      return ['open, resolved or superseded', message]
    case 'disposition_feedback':
      return ['updated feedback exactly for open findings', message]
    case 'duplicate_finding':
      return ['a unique finding ID', message]
    case 'invalid_scope_path':
      return ['a repository-relative path', message]
    case 'unavailable_check':
      return [
        'an executable check available at the required stage',
        'Provide the check or correct the check list.',
      ]
    case 'invalid_task':
      return ['unique task IDs, criteria and non-overlapping checks', message]
    case 'invalid_string':
      return ['non-empty text', 'Provide the requested text.']
    case 'omitted_criterion':
      return [
        message,
        'Add a verification obligation for the missing criterion.',
      ]
    case 'pattern':
      if (message.endsWith('\\S'))
        return [
          'non-blank text',
          'Provide a string containing non-whitespace characters.',
        ]
      break
    case 'type':
      return [
        message.split(', got ')[0].replace(/^expected /, ''),
        'Use the required JSON type.',
      ]
  }
  return [
    message,
    'Correct the indicated value and resubmit the complete result.',
  ]
}

export function submissionIssues(error: unknown, args: unknown) {
  const issues =
    error instanceof PlanValidationError
      ? error.issues
      : [
          {
            path: '$',
            code: 'invalid_submission',
            message: error instanceof Error ? error.message : String(error),
          },
        ]
  return describeIssues(issues, args)
}

export function describeIssues(issues: PlanValidationIssue[], args: unknown) {
  return issues.map((issue) => {
    const [expected, correction] = guidance(issue)
    return {
      ...issue,
      received:
        issue.received === undefined
          ? receivedAt(args, issue.path)
          : issue.received,
      expected: issue.expected ?? expected,
      correction: issue.correction ?? correction,
    }
  })
}
