import { createActor, fromPromise } from 'xstate'
import {
  runAgent,
  type AgentRunOptions,
  type AgentRunResult,
} from '../agents.ts'
import type { AgentProfile, AgentRole } from '../types.ts'
interface AgentActorInput extends AgentRunOptions {
  repositoryRoot: string
  role: AgentRole
  prompt: string
  profile: AgentProfile
}

const agentActor = fromPromise<AgentRunResult, AgentActorInput>(({ input }) =>
  runAgent(input.repositoryRoot, input.role, input.prompt, input, input.profile)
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
