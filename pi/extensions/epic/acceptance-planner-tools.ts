import * as fs from 'node:fs/promises'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { registerSubmissionTool } from './submission-tools.ts'
import {
  acceptanceContract,
  validateAcceptancePlanContext,
  type AcceptancePlanContext,
} from './acceptance-plan-session.ts'
export function registerAcceptancePlannerTools(
  pi: ExtensionAPI,
  context: AcceptancePlanContext
): void {
  registerSubmissionTool(pi, acceptanceContract(context))
}
export default async function acceptancePlannerTools(
  pi: ExtensionAPI
): Promise<void> {
  const contextPath = process.env.PI_EPIC_ACCEPTANCE_CONTEXT
  if (process.env.PI_EPIC_ROLE !== 'verification-planner' || !contextPath)
    throw new Error(
      'Acceptance planner tools require an explicit verification-planner context.'
    )
  const context: unknown = JSON.parse(await fs.readFile(contextPath, 'utf8'))
  registerAcceptancePlannerTools(pi, validateAcceptancePlanContext(context))
}
