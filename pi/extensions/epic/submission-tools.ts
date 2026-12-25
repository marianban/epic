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
    const attempt = session.observe({ ...event })
    // Also stops batches after pre-execution validation errors exhaust the allowance.
    if (attempt && session.terminal) ctx.abort()
  })

  // Only a normal stop can be an omission. Leave retries and queued work to Pi.
  let reminded = false
  pi.on('agent_before_settle', (event) => {
    const last = event.context.llmMessages.at(-1)
    if (
      reminded ||
      !session.awaitingSubmission ||
      event.outcome !== 'completed' ||
      event.continue ||
      event.context.pendingMessages.length ||
      last?.role !== 'assistant' ||
      last.stopReason !== 'stop'
    )
      return
    reminded = true
    return {
      entries: [
        {
          type: 'custom_message',
          customType: 'epic-submission-reminder',
          display: false,
          content: `No submission was accepted. Call ${contract.toolName} alone now with the complete result of your work. Use the existing evidence and correct any validation errors. Do not repeat completed work or invent results. Assistant text cannot submit the result.`,
        },
      ],
      continue: true,
    }
  })
}
