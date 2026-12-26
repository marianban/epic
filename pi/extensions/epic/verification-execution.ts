import { compile } from '@earendil-works/pi-schema'
import {
  executionSchema,
  type VerificationExecution,
} from './verification-contract.ts'
import { compileNodeCheck } from './node-check-compiler.ts'
import { listsGitChanges } from './project-changes.ts'
import { regexSyntaxError } from './command-syntax.ts'
import { shellSyntaxError, shellSyntaxTimeoutMs } from './shell-syntax.ts'
import {
  syntaxIssue,
  type PlanValidationIssue,
} from './plan-validation-error.ts'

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
      return [
        syntaxIssue(
          path,
          'invalid_javascript',
          error.message,
          'a valid async JavaScript function body',
          error.message.includes('import statement')
            ? 'Use dynamic import() instead of a static import.'
            : 'Correct the syntax in source and recheck the body.'
        ),
      ]
    }
  } else if (checkSyntax) {
    const shell = shellSyntaxError(input, shellSyntaxTimeoutMs)
    if (shell)
      return [
        syntaxIssue(
          path,
          'invalid_shell_syntax',
          shell,
          'a complete /bin/sh command',
          'Check quoting and close any unfinished shell constructs.'
        ),
      ]
    const regex = regexSyntaxError(input)
    if (regex)
      return [
        syntaxIssue(
          path,
          'invalid_regex',
          regex,
          'a valid JavaScript regular expression',
          'Correct the regex literal in the Node eval argument.'
        ),
      ]
  }
  return []
}
