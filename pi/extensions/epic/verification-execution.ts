import { compile } from '@earendil-works/pi-schema'
import {
  executionSchema,
  type VerificationExecution,
} from './verification-contract.ts'
import { compileNodeCheck } from './node-check-compiler.ts'
import { listsGitChanges } from './project-changes.ts'
import { regexSyntaxError } from './command-syntax.ts'
import { shellSyntaxError, shellSyntaxTimeoutMs } from './shell-syntax.ts'
import type { PlanValidationIssue } from './plan-validation-error.ts'

const validator = compile(executionSchema)
export function executionText(value: VerificationExecution) {
  return value.kind === 'node' ? value.source : value.command
}

export function executionIssues(
  value: unknown,
  prefix: string,
  checkSyntax: boolean
): PlanValidationIssue[] {
  if (!validator.check(value)) {
    const issues = validator.errors(value).map((e) => ({
      path: prefix + e.path.replaceAll('/', '.'),
      code: e.keyword,
      message: e.message,
    }))
    return issues
  }
  const input = executionText(value)
  const path = prefix + (value.kind === 'node' ? '.source' : '.command')
  if (listsGitChanges(input, true))
    return [
      {
        path,
        code: 'git_change_command',
        message:
          'Incompatible Git change command. Use project_changes instead.',
      },
    ]
  if (value.kind === 'node') {
    try {
      compileNodeCheck(input)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return [{ path, code: 'invalid_javascript', message: error.message }]
    }
  } else if (checkSyntax) {
    const shell = shellSyntaxError(input, shellSyntaxTimeoutMs)
    if (shell) return [{ path, code: 'invalid_shell_syntax', message: shell }]
    const regex = regexSyntaxError(input)
    if (regex) return [{ path, code: 'invalid_regex', message: regex }]
  }
  return []
}
