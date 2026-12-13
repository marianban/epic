import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  implementationSchema,
  implementerResultKind,
  implementerToolName,
  validateSubmission,
} from './implementer-submission.ts'

export function registerImplementerTools(
  pi: ExtensionAPI,
  browserSmoke: boolean
): void {
  pi.registerTool({
    name: implementerToolName,
    label: 'Submit implementation',
    description:
      'Finish implementation or repair. Submit a summary and the checks run. Correct validation errors in this session. Call this tool alone as your final action.',
    executionMode: 'sequential',
    parameters: implementationSchema(browserSmoke),
    constrainedSampling: { type: 'json_schema', strict: 'prefer' },
    prepareArguments(args) {
      validateSubmission(args, browserSmoke)
      return args
    },
    async execute(_id, args) {
      validateSubmission(args, browserSmoke)
      return {
        content: [{ type: 'text', text: 'Implementation accepted.' }],
        details: { kind: implementerResultKind },
        terminate: true,
      }
    },
  })
  pi.on('tool_execution_end', (event, ctx) => {
    if (event.toolName === implementerToolName && !event.isError) ctx.abort()
  })
}

export default function implementerTools(pi: ExtensionAPI): void {
  const browserSmoke = process.env.PI_EPIC_BROWSER_SMOKE
  if (
    process.env.PI_EPIC_ROLE !== 'implementer' ||
    (browserSmoke !== 'true' && browserSmoke !== 'false')
  )
    throw new Error(
      'Implementation submission requires an explicit implementer task context.'
    )
  registerImplementerTools(pi, browserSmoke === 'true')
}
