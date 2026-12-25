import { renderPrompt } from './prompt-template.ts'
import type { AgentRunResult } from './agents.ts'
import { taskHandoffPath } from './artifact-paths.ts'
import {
  handoffHash,
  previousTaskHandoff,
  readTaskHandoff,
  validateHandoffMarkdown,
  writeTaskHandoff,
} from './handoff-store.ts'
import type { AgentRole, EpicDomainState } from './types.ts'
import type {
  HumanDecision,
  HumanReviewReport,
  ManualReview,
} from './verification-types.ts'
import { summarizeVerificationCycle } from './verification-summary.ts'

const taskContextRoles: readonly AgentRole[] = [
  'implementer',
  'reviewer',
  'task-reviewer',
  'verification-planner',
  'verification-plan-reviewer',
  'verifier',
]

export async function withTaskHandoff(
  state: EpicDomainState,
  role: AgentRole,
  prompt: string
): Promise<string> {
  if (!taskContextRoles.includes(role)) return prompt
  const previous = await previousTaskHandoff(state)
  if (!previous) return prompt
  return renderPrompt('sections/prior-task-context', {
    previousHandoff: previous.markdown.trimEnd(),
    taskInstructions: prompt,
  })
}

export interface TaskHandoffInput {
  plan: string
  taskArtifact: string
  diff: string
  applicationFingerprint: string
  report: HumanReviewReport
  manualReview: ManualReview
  decisions: HumanDecision[]
}

export async function prepareTaskHandoff(
  state: EpicDomainState,
  input: TaskHandoffInput,
  run: (prompt: string) => Promise<AgentRunResult>
): Promise<{ path: string; reused: boolean }> {
  const task = state.tasks?.[state.currentTaskIndex]
  if (!task || !state.taskBaselineSha || input.report.taskId !== task.id)
    throw new Error(
      'Handoff generation requires the accepted current task and baseline.'
    )
  const previous = await previousTaskHandoff(state)
  const prompt = renderPrompt('handoff-writer', {
    epic: state.epic,
    approvedPlan: input.plan,
    acceptedTask: JSON.stringify(task),
    taskArtifact: input.taskArtifact,
    previousHandoffSection: previous
      ? renderPrompt('sections/previous-handoff', { previousHandoff: previous.markdown })
      : renderPrompt('sections/no-previous-handoff', {}),
    taskDiff: input.diff,
    verificationResults: JSON.stringify({
      reportId: input.report.id,
      identity: input.report.identity,
      readiness: input.report.readiness,
      criteria: input.report.criteria,
      findings: input.report.findings,
      unresolved: input.report.unresolved,
      problems: input.report.problems,
      artifacts: input.report.artifacts,
      cycle:
        input.report.cycle && summarizeVerificationCycle(input.report.cycle),
    }),
    humanReview: JSON.stringify({ manualReview: input.manualReview, decisions: input.decisions }),
  })
  const inputHash = handoffHash(
    JSON.stringify({
      prompt,
      applicationFingerprint: input.applicationFingerprint,
      baseline: state.taskBaselineSha,
      approvedHead: state.approvedTaskHeadSha,
      previousMetadata: previous?.metadata,
    })
  )
  const existing = await readTaskHandoff(state, state.currentTaskIndex)
  if (existing?.metadata.inputHash === inputHash) {
    return {
      path: taskHandoffPath(state, state.currentTaskIndex),
      reused: true,
    }
  }
  const result = await run(prompt)
  if (result.exitCode !== 0)
    throw new Error(
      `Handoff writer failed: ${result.failureReason || result.stderr || result.output.slice(-2_000)}`
    )
  const markdown = validateHandoffMarkdown(result.output)
  const file = await writeTaskHandoff(state, {
    markdown,
    metadata: {
      formatVersion: 1,
      epicId: state.epicId,
      taskId: task.id,
      ordinal: state.currentTaskIndex + 1,
      reportId: input.report.id,
      identity: input.report.identity,
      inputHash,
      contentHash: handoffHash(markdown),
    },
  })
  return { path: file, reused: false }
}
