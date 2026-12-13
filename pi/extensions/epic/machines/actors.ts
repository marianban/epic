import type { AgentSkills } from '../package-skills.ts'
import { createActor, fromPromise } from 'xstate'
import { runAgent, type AgentRunResult } from '../agents.ts'
import type { AgentProfile, AgentRole } from '../types.ts'
import type { AcceptancePlanContext, OnPlanSubmission } from '../acceptance-plan-session.ts'

interface AgentActorInput {
  packageSkills?: AgentSkills
  browserSmoke?: boolean
  acceptancePlan?: AcceptancePlanContext
  onPlanSubmission?: OnPlanSubmission
  repositoryRoot: string
  agentRunDirectory: string
  role: AgentRole
  prompt: string
  profile: AgentProfile
  bridge?: { url: string; token: string }
  timeoutMs: number
  signal?: AbortSignal
  onProgress?: (message: string) => void
}

const agentActor = fromPromise<AgentRunResult, AgentActorInput>(({ input }) =>
  runAgent(input.repositoryRoot, input.role, input.prompt, {
    packageSkills: input.packageSkills,
    agentRunDirectory: input.agentRunDirectory,
    browserSmoke: input.browserSmoke,
    acceptancePlan: input.acceptancePlan,
    onPlanSubmission: input.onPlanSubmission,
    bridge: input.bridge,
    signal: input.signal,
    onProgress: input.onProgress,
    timeoutMs: input.timeoutMs,
  }, input.profile)
)

/** One Pi role invocation is a one-shot XState promise actor. */
export async function runAgentActor(
  input: AgentActorInput
): Promise<AgentRunResult> {
  const actor = createActor(agentActor, { input })
  return new Promise<AgentRunResult>((resolve, reject) => {
    actor.subscribe({
      next: (snapshot) => {
        if (snapshot.status === 'done') {
          resolve(snapshot.output)
          actor.stop()
        }
      },
      complete: () => actor.stop(),
      error: (error) => {
        actor.stop()
        reject(error)
      },
    })
    actor.start()
  })
}
