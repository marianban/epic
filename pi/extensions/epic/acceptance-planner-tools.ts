import {
  AcceptanceDraft,
  draftToolNames,
  draftTools,
} from './acceptance-draft.ts'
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
  const draft = new AcceptanceDraft(context)
  for (const name of draftToolNames) {
    const { schema, description } = draftTools[name]
    pi.registerTool({
      name,
      label: name.replaceAll('_', ' '),
      description,
      parameters: schema,
      executionMode: 'sequential',
      prepareArguments(args) {
        draft.prepare(name, args)
        return args
      },
      async execute(_id, args) {
        const edit = draft.prepare(name, args)
        edit.commit()
        return {
          content: [{ type: 'text', text: JSON.stringify(edit.details) }],
          details: edit.details,
        }
      },
    })
  }
  registerSubmissionTool(pi, acceptanceContract(context, draft))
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
