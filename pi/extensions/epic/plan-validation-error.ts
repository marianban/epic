export interface PlanValidationIssue {
  path: string
  code: string
  message: string
  expected?: string
  correction?: string
  received?: unknown
  example?: unknown
  template?: unknown
}

export function formatPlanIssues(issues: PlanValidationIssue[]): string {
  return issues.map(({ path, message }) => `${path}: ${message}`).join('\n')
}

export function syntaxIssue(
  path: string,
  code: string,
  observed: string,
  expected: string,
  correction: string
): PlanValidationIssue {
  return {
    path,
    code,
    expected,
    correction,
    received: observed,
    message: `${observed} — Expected ${expected}. ${correction}`,
  }
}

export class PlanValidationError extends Error {
  readonly issues: PlanValidationIssue[]
  constructor(issues: PlanValidationIssue[]) {
    super(formatPlanIssues(issues))
    this.name = 'PlanValidationError'
    this.issues = issues
  }
}
