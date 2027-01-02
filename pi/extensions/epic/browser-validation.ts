export interface BrowserValidationIssue {
  code: string
  path: string
  message: string
}

export class BrowserValidationError extends Error {
  readonly issues: BrowserValidationIssue[]

  constructor(issues: BrowserValidationIssue[]) {
    super(issues.map(({ path, message }) => `${path}: ${message}`).join('\n'))
    this.name = 'BrowserValidationError'
    this.issues = issues
  }
}

export class BrowserValidation {
  private readonly issues: BrowserValidationIssue[] = []

  add(code: string, path: string, message: string) {
    this.issues.push({ code, path, message })
  }

  assertValid() {
    if (this.issues.length) throw new BrowserValidationError(this.issues)
  }
}
