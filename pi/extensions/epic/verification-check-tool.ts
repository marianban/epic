import { describeIssues } from './submission-diagnostics.ts'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { arr, obj, type Static } from '@earendil-works/pi-schema'
import { text } from './submission-contract.ts'
import { executionSchema } from './verification-contract.ts'
import { executionIssues } from './verification-execution.ts'

export const checkToolName = 'validate_verification_checks'
const parameters = obj({
  checks: arr(obj({ id: text, execution: executionSchema }), {
    minItems: 1,
    maxItems: 64,
  }),
})
export function registerCheckTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: checkToolName,
    label: 'Validate verification checks',
    description:
      'Compile Node bodies or parse shell commands without executing or spending a submission attempt.',
    parameters,
    async execute(_id, { checks }: Static<typeof parameters>, signal) {
      const seen = new Set<string>()
      const results = checks.map(({ id, execution }, i) => {
        signal?.throwIfAborted()
        const issues = executionIssues(
          execution,
          'checks[' + i + '].execution',
          true
        )
        if (seen.has(id))
          issues.push({
            path: `checks[${i}].id`,
            code: 'duplicate_check',
            message: 'Duplicate check ID ' + id,
            expected: 'a unique check ID',
            correction: 'Give this check a distinct ID.',
          })
        seen.add(id)
        return {
          id,
          valid: !issues.length,
          issues: describeIssues(issues, { checks }),
        }
      })
      const details = { valid: results.every((r) => r.valid), results }
      return {
        content: [{ type: 'text', text: JSON.stringify(details) }],
        details,
      }
    },
  })
}
