import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  SubmissionSession,
  type SubmissionContract,
} from './submission-session.ts'

export function registerSubmissionTool<T>(
  pi: ExtensionAPI,
  contract: SubmissionContract<T>
) {
  const session = new SubmissionSession(contract)
  pi.registerTool({
    name: contract.toolName,
    label: contract.toolName.replaceAll('_', ' '),
    description: contract.description,
    parameters: contract.schema,
    constrainedSampling: contract.constrainedSampling,
    executionMode: 'sequential',
    prepareArguments(args) {
      session.validate(args)
      return args
    },
    async execute(id) {
      const value = session.validateCall(id)
      return {
        content: [{ type: 'text', text: 'Submission accepted.' }],
        details: contract.acknowledgement(value),
        terminate: true,
      }
    },
  })
  pi.on('tool_execution_start', (event) => {
    session.observe({ ...event })
  })
  pi.on('tool_execution_end', (event, ctx) => {
    session.observe({ ...event })
    // Also stops batches after pre-execution validation errors exhaust the allowance.
    if (session.terminal) ctx.abort()
  })
}
