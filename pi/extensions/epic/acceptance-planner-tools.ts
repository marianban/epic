import * as fs from 'node:fs/promises'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import { verificationPlanSchema } from './verification-contract.ts'
import { PlanValidationError } from './verification-plan.ts'
import {
  AcceptancePlanSession,
  acceptancePlanResultKind,
  acceptancePlanToolName,
  validateAcceptancePlanContext,
  type AcceptancePlanContext,
} from './acceptance-plan-session.ts'

export function registerAcceptancePlannerTools(
  pi: ExtensionAPI,
  context: AcceptancePlanContext
): void {
  const session = new AcceptancePlanSession(context)
  pi.registerTool({
    name: acceptancePlanToolName,
    label: 'Submit acceptance plan',
    executionMode: 'sequential',
    description:
      'Submit the complete acceptance plan for local validation. Correct field-path errors in this same session. Only successful submission establishes the plan; assistant prose cannot submit it. This tool never executes verification or edits application files.',
    parameters: verificationPlanSchema,
    constrainedSampling: false,
    prepareArguments(parameters) {
      // Pi's own schema check would otherwise stop before semantic feedback.
      // Validate without changing the original arguments or inserting defaults.
      session.validate(parameters)
      return parameters
    },
    async execute(id): Promise<AgentToolResult<unknown>> {
      if (session.terminal)
        throw new Error('Acceptance planning session is already complete.')
      try {
        // Pi may coerce tool arguments; acceptance requires the original data.
        const plan = session.validateCall(id)
        return {
          content: [{ type: 'text', text: 'Acceptance plan validated.' }],
          details: { kind: acceptancePlanResultKind, plan },
          terminate: true,
        }
      } catch (error) {
        if (!(error instanceof PlanValidationError)) throw error
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                issues: error.issues,
                instruction:
                  'Correct the plan and call submit_acceptance_plan again.',
              }),
            },
          ],
          details: { kind: acceptancePlanResultKind, issues: error.issues },
          isError: true,
        }
      }
    },
  })
  pi.on('tool_execution_start', (event) => {
    session.observe({ ...event })
  })
  pi.on('tool_execution_end', (event, ctx) => {
    session.observe({ ...event })
    // Also stops batches containing further tools and failures rejected before execute().
    if (session.terminal) ctx.abort()
  })
}

/** Loaded exclusively into the read-only verification-planner subprocess. */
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
