import type {
  EpicDomainState,
  EpicTask,
  PlanReviewInstruction,
  ScoutReport,
} from './types.ts'
import { extractReviewInstructions } from './plan-review.ts'
import { renderPrompt } from './prompt-template.ts'

function formatInstructions(instructions: PlanReviewInstruction[]): string {
  return instructions.map((item) => `- line ${item.lineNumber}: ${item.text}`).join('\n')
}

function currentTaskSection(task: EpicTask | undefined): string {
  return task
    ? renderPrompt('sections/current-task', { currentTask: JSON.stringify(task) })
    : renderPrompt('sections/no-current-task', {})
}

function taskArtifactSection(taskArtifact: string): string {
  return taskArtifact
    ? renderPrompt('sections/task-artifact', { taskArtifact })
    : renderPrompt('sections/no-task-artifact', {})
}

export function scoutEpicPrompt(
  state: EpicDomainState,
  focusedQuestions: string[] = []
): string {
  const focusedQuestionsSection = focusedQuestions.length
    ? '\n\n' + renderPrompt('sections/scout-focused-questions', {
        focusedQuestions: focusedQuestions.map((question) => `- ${question}`).join('\n'),
      })
    : ''
  return renderPrompt('scout', {
    epic: state.epic,
    repositoryRoot: state.repositoryRoot,
    focusedQuestionsSection,
  })
}

export function plannerEpicPrompt(
  state: EpicDomainState,
  report: ScoutReport,
  currentPlan: string | null,
  instructions: PlanReviewInstruction[] = []
): string {
  return renderPrompt('planner', {
    planningMode: renderPrompt(
      currentPlan ? 'sections/planner-revise' : 'sections/planner-initial',
      {}
    ),
    epic: state.epic,
    scoutReport: JSON.stringify(report),
    currentPlanSection: currentPlan
      ? renderPrompt('sections/current-plan', { currentPlan })
      : renderPrompt('sections/no-current-plan', {}),
    reviewInstructionsSection: instructions.length
      ? renderPrompt('sections/human-review-instructions', {
          instructions: formatInstructions(instructions),
        })
      : renderPrompt('sections/no-human-review-instructions', {}),
  })
}

export function implementerTask(
  state: EpicDomainState,
  plan: string,
  feedback = '',
  taskArtifact = ''
): string {
  const task = state.tasks?.[state.currentTaskIndex]
  const humanInstructions = extractReviewInstructions(taskArtifact)
  return renderPrompt('implementer', {
    epic: state.epic,
    approvedPlan: plan,
    currentTaskSection: currentTaskSection(task),
    taskArtifactSection: taskArtifactSection(taskArtifact),
    humanImplementationInstructionsSection: humanInstructions.length
      ? renderPrompt('sections/human-implementation-instructions', {
          instructions: formatInstructions(humanInstructions),
        })
      : renderPrompt('sections/no-human-implementation-instructions', {}),
    repairSection: feedback
      ? renderPrompt('sections/implementer-repair', { repairFeedback: feedback })
      : renderPrompt('sections/implementer-initial', {}),
    resultInstructions: renderPrompt(
      task?.requiredChecks.includes('browser-smoke')
        ? 'sections/implementer-browser-result'
        : 'sections/implementer-standard-result',
      {}
    ),
  })
}

export function reviewerTask(
  state: EpicDomainState,
  plan: string,
  diff: string,
  checks: string,
  taskArtifact: string,
  changedPaths: readonly string[]
): string {
  return renderPrompt('reviewer', {
    epic: state.epic,
    approvedPlan: plan,
    currentTaskSection: currentTaskSection(state.tasks?.[state.currentTaskIndex]),
    taskArtifactSection: taskArtifactSection(taskArtifact),
    changedPaths: changedPaths.length
      ? changedPaths.map((path) => `- ${path}`).join('\n')
      : '- None',
    implementationDiff: diff,
    checkSummary: checks,
  })
}

export interface TaskPlannerRepairContext {
  previousOutput: string
  errors: string[]
  repairAttempt: number
  maxRepairAttempts: number
}

export function taskPlannerTask(
  state: EpicDomainState,
  plan: string,
  availableChecks: readonly string[],
  repair?: TaskPlannerRepairContext
): string {
  return renderPrompt('task-planner', {
    epic: state.epic,
    approvedPlan: plan,
    availableChecks: availableChecks.length ? availableChecks.join(', ') : '(none)',
    attemptSection: repair
      ? renderPrompt('sections/task-planner-repair', {
          repairAttempt: String(repair.repairAttempt),
          maxRepairAttempts: String(repair.maxRepairAttempts),
          validationErrors: repair.errors.map((error) => `- ${error}`).join('\n'),
          previousOutput: repair.previousOutput,
        })
      : renderPrompt('sections/task-planner-initial', {}),
  })
}

export function taskReviewTask(
  state: EpicDomainState,
  taskMarkdown: string,
  instructions: PlanReviewInstruction[]
): string {
  return renderPrompt('task-reviewer', {
    epic: state.epic,
    taskMarkdown,
    instructions: formatInstructions(instructions),
  })
}
