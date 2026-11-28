export interface PlanValidationIssue {
  path: string
  code: string
  message: string
}

export class PlanValidationError extends Error {
  readonly issues: PlanValidationIssue[]
  constructor(issues: PlanValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n'))
    this.name = 'PlanValidationError'
    this.issues = issues
  }
}
