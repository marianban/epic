import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { registerSubmissionTool } from './submission-tools.ts'
import { implementationContract } from './implementer-submission.ts'
export function registerImplementerTools(
  pi: ExtensionAPI,
  browserSmoke: boolean,
  reportableCommands?: string[]
): void {
  registerSubmissionTool(
    pi,
    implementationContract(browserSmoke, reportableCommands)
  )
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
  const ids = process.env.PI_EPIC_REPORTABLE_COMMANDS
  registerImplementerTools(
    pi,
    browserSmoke === 'true',
    ids === undefined ? undefined : JSON.parse(ids)
  )
}
