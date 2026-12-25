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
      if (new Set(checks.map((c) => c.id)).size !== checks.length)
        throw new Error('Duplicate check ID.')
      const results = checks.map(({ id, execution }, i) => {
        signal?.throwIfAborted()
        const issues = executionIssues(
          execution,
          'checks[' + i + '].execution',
          true
        )
        return { id, valid: !issues.length, issues }
      })
      const details = { valid: results.every((r) => r.valid), results }
      return {
        content: [{ type: 'text', text: JSON.stringify(details) }],
        details,
      }
    },
  })
}
