import { criteriaProgress } from './criteria-progress.ts'
import { normalizeTokenUsage, aggregateTokenUsage } from './token-usage.ts'
import { canRepairReviewedTask } from '../failure-review.ts'
import { failureReviewItems } from './failure-review-items.ts'
import { currentManualReview } from '../manual-review.ts'
import { canApproveTask, canRepairTask, reviewPhase } from '../task-review-policy.ts'
import { manualReviewSubmission } from './manual-review-submission.ts'
import { finalVerificationStatus, interruptedReview, resumeReviewMessage } from '../final-verification-status.ts'
import { acceptancePlanningFailureMessage } from '../acceptance-planning-recovery.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hyperlink } from '@earendil-works/pi-tui'
import type {
  EpicDomainState,
  EpicEvent,
  EpicStage,
  EpicTask,
  PendingHumanAction,
} from '../types.ts'
import { currentTaskArtifactPath } from '../artifact-paths.ts'
import {
  EPIC_COMMANDS,
  type EpicCommandName,
  slashCommand,
} from '../commands.ts'
import {
  type DashboardAction,
  type DashboardActionRequest,
  type ActiveAgentRun,
  type DashboardProjection,
  type DashboardProjectionInput,
  type EpicDashboardState,
  type EpicDashboardStatus,
  type CurrentTaskDashboardState,
  type TaskDashboardStatus,
  type TaskDiffDashboardState,
  type ProgressMetric,
  type TokenUsage,
} from './types.ts'
import { projectPipelineState } from './pipeline-projection.ts'

const STAGE_STATUS: Record<EpicStage, EpicDashboardStatus> = {
  planning_acceptance: 'in-progress',
  acceptance_planning_failed: 'escalating',
  verifying_acceptance: 'in-progress',
  finalizing_report: 'in-progress',
  idle: 'in-progress',
  scouting: 'in-progress',
  planning: 'in-progress',
  awaiting_plan_review: 'review',
  revising_plan: 'refinement',
  awaiting_plan_approval: 'review',
  decomposing_tasks: 'decomposing',
  awaiting_task_approval: 'review',
  awaiting_task_review: 'review',
  revising_task: 'refinement',
  checkpointing_plan: 'decomposed',
  implementing: 'in-progress',
  running_fast_checks: 'in-progress',
  repairing_fast_checks: 'in-progress',
  running_full_checks: 'in-progress',
  repairing_full_checks: 'in-progress',
  starting_dev_server: 'in-progress',
  running_browser_smoke: 'in-progress',
  repairing_browser_smoke: 'in-progress',
  reviewing: 'in-progress',
  repairing_review: 'in-progress',
  escalating: 'escalating',
  recovering: 'escalating',
  final_verification: 'in-progress',
  completed: 'completed',
  failed: 'failed',
}

interface DashboardRunState extends EpicDomainState {
  stage: EpicStage
  createdAt: string
  updatedAt: string
  pendingHumanAction?: PendingHumanAction
}

function timestampMs(value: string, field: string): number {
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid ${field} timestamp: ${value}`)
  }
  return parsed
}

function nonNegativeInteger(value: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative integer.`)
  }
  return value
}

function requiredPayloadString(event: EpicEvent, field: string): string {
  const value = event.payload[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `Event ${event.id} has an invalid ${field}; agent events require a non-empty string.`
    )
  }
  return value
}

function progress(completed: number, total: number): ProgressMetric {
  if (completed > total) {
    throw new Error(
      `Progress cannot exceed its total: completed=${completed}, total=${total}.`
    )
  }
  return {
    completed,
    total,
    percent: total === 0 ? 0 : (completed / total) * 100,
  }
}

function dashboardStatus(state: DashboardRunState): EpicDashboardStatus {
  const status = STAGE_STATUS[state.stage]
  if (status === undefined) {
    throw new Error(`Unsupported epic stage: ${String(state.stage)}`)
  }
  return status
}

function action(
  id: string,
  label: string,
  command: EpicCommandName,
  kind: DashboardAction['kind']
): DashboardAction {
  return { id, label, command: slashCommand(command), kind }
}

export const CONTINUE_PLAN_ACTION = {
  id: 'continue-plan',
  label: 'Continue',
  kind: 'primary',
} as const satisfies DashboardAction

export const CONTINUE_TASK_REVIEW_ACTION = {
  id: 'continue-task-review',
  label: 'Continue',
  kind: 'primary',
} as const satisfies DashboardAction

function linkedFile(filePath: string, label: string): string {
  return hyperlink(label, pathToFileURL(filePath).toString())
}

function planMessage(state: DashboardRunState): string {
  const verb = state.planRevision > 1 ? 'refined' : 'created'
  const plan = linkedFile(state.planPath, 'plan.md')
  return `${plan} has been ${verb}. Comments marked with R: will be refined.`
}

function taskMessage(state: DashboardRunState): string {
  const task = linkedFile(
    currentTaskArtifactPath(state),
    `task-${String(state.currentTaskIndex + 1).padStart(3, '0')}.md`
  )
  return `${task} is ready. Choose Continue to revise the task if it contains R: comments or approve it when there are none.`
}

function taskReviewMessage(
  state: DashboardRunState,
  readiness: EpicDomainState['verificationReadiness'],
  manualFailures: boolean,
  manualApprovalReady: boolean,
  repairAvailable: boolean
): string | undefined {
  if (readiness === 'verified' && !manualFailures) return undefined
  if (manualApprovalReady)
    return 'All manual review steps passed. Continue to approve the task.'

  if (readiness === 'issues_remaining' && !repairAvailable)
    return 'Recorded findings have been dismissed or accepted. Complete the manual review steps, then choose Continue.'

  const status = manualFailures
    ? 'Manual review found incorrect behavior. Requested fixes will use the recorded observations.'
    : readiness === 'issues_remaining'
    ? 'Verification found unresolved issues.'
    : 'Verification needs manual confirmation.'
  const instructions = state.lastVerificationReportPath
    ? [
        repairAvailable
          ? 'Choose Continue (request fixes) to grant one additional attempt per repair item and fifteen additional minutes.'
          : 'No actionable failure is recorded. Review the unresolved evidence manually.',
        ...(repairAvailable ? [] : ['Complete the manual review steps, then choose Continue.']),
      ].join(' ')
    : 'No verification report is available for this task.'
  return [status, state.failureReason, instructions].filter(Boolean).join(' ')
}

function currentTaskDefinition(state: DashboardRunState): EpicTask {
  const index = nonNegativeInteger(state.currentTaskIndex, 'currentTaskIndex')
  const task = state.tasks?.[index]
  if (task === undefined) {
    throw new Error(`currentTaskIndex must refer to an existing task.`)
  }
  return task
}

function actionRequired(
  state: DashboardRunState,
  activeOperation: boolean,
  boundaryFailureReason: string | undefined,
  taskState: string | undefined,
  recovery: DashboardProjectionInput['boundary']['recoveryDiagnostics'],
  verificationRecord: DashboardProjectionInput['verificationRecord']
): DashboardActionRequest | undefined {
  if (activeOperation) return undefined

  switch (state.stage) {
    case 'awaiting_plan_review':
    case 'awaiting_plan_approval':
      return {
        id: 'plan-action-required',
        severity: 'warning',
        title: 'Plan is ready',
        message: planMessage(state),
        actions: [CONTINUE_PLAN_ACTION],
      }
    case 'awaiting_task_approval':
      return {
        id: 'task-action-required',
        severity: 'warning',
        title: 'Task is ready',
        message: taskMessage(state),
        actions: [CONTINUE_TASK_REVIEW_ACTION],
      }
    case 'acceptance_planning_failed':
      return {
        id: 'acceptance-planning-failed',
        severity: 'critical',
        title: acceptancePlanningFailureMessage(taskState ?? ''),
        message: state.failureReason ?? boundaryFailureReason,
        actions: [
          action(EPIC_COMMANDS.resume, 'Retry acceptance planning', EPIC_COMMANDS.resume, 'primary'),
        ],
      }
    case 'awaiting_task_review':
      {
        const task = currentTaskDefinition(state)
        const manualReview = verificationRecord ? currentManualReview(verificationRecord) : undefined
        const readiness = verificationRecord?.report ? verificationRecord.report.readiness : state.verificationReadiness
        const manualFailures = manualReview?.items.some((item) => item.status === 'failed') ?? false
        const manualApprovalReady = verificationRecord?.report ? canApproveTask(verificationRecord) : false
        const repairAvailable = verificationRecord?.report ? canRepairReviewedTask(verificationRecord) || manualFailures : canRepairTask(readiness, manualFailures)
        const submission = verificationRecord?.report && manualReviewSubmission(verificationRecord)
        const interruption = submission?.kind === 'verify' && verificationRecord?.report
          ? interruptedReview(verificationRecord.report) : undefined
        const showFailures = !interruption && verificationRecord?.report && reviewPhase(verificationRecord) !== 'manual'
        const reviewActions: DashboardAction[] | undefined = manualReview && submission ? [
          { id: 'manual-review-submit', label: submission.label, submissionKind: submission.kind, kind: 'primary', manualReview, disabled: submission.kind === 'incomplete' },
          { id: 'manual-review-history', label: 'Review history', manualReview },
        ] : undefined
        return {
          id: 'task-action-required',
          severity: 'warning',
          title: interruption ? 'Verification interrupted' : 'Task awaits human review',
          message: interruption ? resumeReviewMessage : submission?.kind === 'manual'
            ? 'All findings resolved. Continue to manual review before approving the task.'
            : showFailures
            ? 'Review the flagged behavior. Pass: accept without a fix · Fail: request a fix · Unchecked: no decision; eligible for repair.'
            : manualApprovalReady
            ? 'All manual review steps passed. Continue to approve the task.'
            : taskReviewMessage(state, readiness, manualFailures, manualApprovalReady, repairAvailable),
          manualReview: interruption ? undefined : manualReview,
          verificationStatus: interruption ?? (verificationRecord?.report ? finalVerificationStatus(verificationRecord) : undefined),
          failureReviewItems: showFailures ? failureReviewItems(verificationRecord) : undefined,
          manualReviewSteps: interruption ? undefined : task.manualReviewSteps,
          verificationReportLink: state.lastVerificationReportPath
            ? linkedFile(state.lastVerificationReportPath.replace(/\.json$/, '.md'), 'Verification report')
            : undefined,
          actions: reviewActions ?? [],
        }
      }
    case 'escalating': {
      const failureReason = state.failureReason ?? boundaryFailureReason
      if (
        typeof failureReason !== 'string' ||
        failureReason.length === 0
      ) {
        throw new Error('Escalating epics must have a failure reason.')
      }
      return {
        id: 'epic-escalation',
        severity: 'critical',
        title: 'Epic requires intervention',
        message: failureReason,
        actions: [
          action(
            EPIC_COMMANDS.resume,
            'Resume',
            EPIC_COMMANDS.resume,
            'primary'
          ),
        ],
      }
    }
    case 'recovering': {
      if (!recovery) throw new Error('Recovering epics require diagnostics.')
      const paths = recovery.changedPaths.length
        ? ` Changed paths: ${recovery.changedPaths.map(({ path, kind }) => `${kind} ${path}`).join(', ')}.`
        : ''
      const label = recovery.action === 'adopt-head'
        ? 'Adopt new HEAD & retry'
        : recovery.requiresRevalidation
          ? 'Adopt changes & revalidate'
          : 'Retry'
      return {
        id: 'epic-recovery',
        severity: 'critical',
        title: 'Epic paused for recovery',
        message: `${recovery.reason}${paths}`,
        actions: [
          action(EPIC_COMMANDS.resume, label, EPIC_COMMANDS.resume, 'primary'),
        ],
      }
    }
    case 'failed':
      return {
        id: 'epic-failure',
        severity: 'critical',
        title: 'Epic failed',
        message: state.failureReason ?? 'The epic stopped because of an unrecoverable failure.',
        actions: [],
      }
    default:
      return undefined
  }
}

function eventKey(event: EpicEvent): string {
  const role = requiredPayloadString(event, 'role')
  const actionName = requiredPayloadString(event, 'action')
  return `${role}:${actionName}`
}

function agentDurationMs(event: EpicEvent): number | undefined {
  const value = event.payload.durationMs
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Event ${event.id} has an invalid agent duration.`)
  }
  return value
}

interface OrderedEvent {
  readonly event: EpicEvent
  readonly timestampMs: number
}

function orderedEvents(events: readonly EpicEvent[]): readonly OrderedEvent[] {
  return events
    .map((event) => ({
      event,
      timestampMs: timestampMs(event.timestamp, `event ${event.id}`),
    }))
    .sort((left, right) => left.timestampMs - right.timestampMs)
}

function agentTimeMs(
  events: readonly EpicEvent[],
  activeAgentRuns: readonly ActiveAgentRun[],
  nowMs: number
): number {
  const active = new Map<string, number>()
  const intervals: (readonly [number, number])[] = []

  for (const { event, timestampMs: eventMs } of orderedEvents(events)) {
    if (event.type !== 'agent_started' && event.type !== 'agent_finished') {
      continue
    }

    const key = eventKey(event)
    if (event.type === 'agent_started') {
      const previous = active.get(key)
      if (previous !== undefined) {
        intervals.push([previous, eventMs])
      }
      // A repeated start means the previous invocation was abandoned before
      // it could write its finish event. Close it at the retry start instead
      // of dropping the elapsed time or letting it contribute forever.
      active.set(key, eventMs)
      continue
    }

    const startedAt = active.get(key)
    if (startedAt === undefined) {
      throw new Error(
        `Agent event ${event.id} finished without a matching start.`
      )
    }
    if (eventMs < startedAt) {
      throw new Error(`Agent event ${event.id} ends before it starts.`)
    }
    const duration = agentDurationMs(event)
    const finishedAt = startedAt + (duration ?? eventMs - startedAt)
    intervals.push([startedAt, finishedAt])
    active.delete(key)
  }

  for (const startedAt of active.values()) {
    // The journal read can see a start written after the refresh sampled now.
    if (startedAt < nowMs) intervals.push([startedAt, nowMs])
  }

  for (const run of activeAgentRuns) {
    if (!Number.isInteger(run.startedAtMs) || run.startedAtMs < 0) {
      throw new Error(
        'Active agent runs require non-negative integer timestamps.'
      )
    }
    if (run.startedAtMs > nowMs) {
      throw new Error('Active agent runs cannot start after now.')
    }
    intervals.push([run.startedAtMs, nowMs])
  }

  // Agent time is the wall-clock time covered by completed or currently
  // running agent calls. Merge overlaps so parallel or duplicated lifecycle
  // events cannot double-count time.
  intervals.sort(([left], [right]) => left - right)
  let total = 0
  let mergedStart: number | undefined
  let mergedEnd: number | undefined
  for (const [start, end] of intervals) {
    if (mergedStart === undefined || mergedEnd === undefined) {
      mergedStart = start
      mergedEnd = end
    } else if (start <= mergedEnd) {
      mergedEnd = Math.max(mergedEnd, end)
    } else {
      total += mergedEnd - mergedStart
      mergedStart = start
      mergedEnd = end
    }
  }
  if (mergedStart !== undefined && mergedEnd !== undefined) {
    total += mergedEnd - mergedStart
  }
  return total
}

function tokenUsage(events: readonly EpicEvent[]): TokenUsage | undefined {
  const finished = events.filter((event) => event.type === 'agent_finished')
  return finished.length === 0 ? { total: 0 } : aggregateTokenUsage(finished.map(normalizeTokenUsage))
}

function completedTaskCount(
  state: DashboardRunState,
  tasks: readonly EpicTask[]
): number {
  const currentTaskIndex = nonNegativeInteger(
    state.currentTaskIndex,
    'currentTaskIndex'
  )
  if (state.stage === 'completed') return tasks.length
  if (tasks.length === 0) {
    if (currentTaskIndex !== 0) {
      throw new Error('An epic without tasks must have currentTaskIndex 0.')
    }
    return 0
  }
  if (currentTaskIndex >= tasks.length) {
    throw new Error('currentTaskIndex must refer to an existing task.')
  }
  return currentTaskIndex
}

const TASK_STAGES = new Set<EpicStage>([
  'awaiting_task_approval',
  'planning_acceptance',
  'acceptance_planning_failed',
  'verifying_acceptance',
  'finalizing_report',
  'awaiting_task_review',
  'revising_task',
  'implementing',
  'running_fast_checks',
  'repairing_fast_checks',
  'running_full_checks',
  'repairing_full_checks',
  'starting_dev_server',
  'running_browser_smoke',
  'repairing_browser_smoke',
  'reviewing',
  'repairing_review',
  'escalating',
])

function taskIdFromEvent(event: EpicEvent): string | undefined {
  const value = event.payload.taskId
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Event ${event.id} has an invalid taskId.`)
  }
  return value
}

function taskEvents(
  events: readonly EpicEvent[],
  type: string,
  taskId: string
): readonly EpicEvent[] {
  return orderedEvents(events)
    .map(({ event }) => event)
    .filter((event) => event.type === type && taskIdFromEvent(event) === taskId)
}

function taskAgentTimeMs(
  events: readonly EpicEvent[],
  activeAgentRuns: readonly ActiveAgentRun[],
  taskId: string,
  nowMs: number
): number {
  return agentTimeMs(
    events.filter((event) => taskIdFromEvent(event) === taskId),
    activeAgentRuns.filter((run) => run.taskId === taskId),
    nowMs
  )
}

function taskAttempt(
  events: readonly EpicEvent[],
  taskId: string
): { readonly current: number } {
  const implementations = events.filter(
    (event) =>
      event.type === 'agent_started' &&
      taskIdFromEvent(event) === taskId &&
      event.payload.role === 'implementer' &&
      event.payload.action === 'implementation'
  )
  return { current: Math.max(1, implementations.length) }
}

function nonNegativeEventInteger(event: EpicEvent, field: string): number {
  const value = event.payload[field]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Event ${event.id} has an invalid ${field}.`)
  }
  return value
}

function reportedPasses(
  events: readonly EpicEvent[],
  tasks: readonly EpicTask[]
): number {
  const latest = new Map<string, EpicEvent>()
  for (const event of events) {
    if (event.type !== 'task_review_completed') continue
    const id = taskIdFromEvent(event)
    if (!id) throw new Error(`Missing task ID on review event ${event.id}.`)
    latest.set(id, event)
  }
  let passed = 0
  for (const task of tasks) {
    const event = latest.get(task.id)
    if (!event) continue
    const count = nonNegativeEventInteger(event, 'criteriaCompleted')
    const total = nonNegativeEventInteger(event, 'criteriaTotal')
    if (total !== task.acceptanceCriteria.length || count > total) {
      throw new Error(`Invalid criteria count ${count}/${total} for ${task.id} in event ${event.id}.`)
    }
    passed += count
  }
  return passed
}

function taskDiff(
  events: readonly EpicEvent[],
  taskId: string
): TaskDiffDashboardState | undefined {
  const latest = taskEvents(events, 'task_diff_updated', taskId).at(-1)
  if (latest === undefined) return undefined
  return {
    filesChanged: nonNegativeEventInteger(latest, 'filesChanged'),
    linesAdded: nonNegativeEventInteger(latest, 'linesAdded'),
    linesDeleted: nonNegativeEventInteger(latest, 'linesDeleted'),
  }
}

function taskAgentName(
  activeAgentRuns: readonly ActiveAgentRun[],
  taskId: string
): string | undefined {
  const role = activeAgentRuns
    .filter((run) => run.taskId === taskId)
    .at(-1)?.role
  if (role === undefined) return undefined
  switch (role) {
    case 'implementer':
      return 'Implementor'
    case 'verification-plan-reviewer':
      return 'Verification Plan Reviewer'
    case 'reviewer':
      return 'Reviewer'
    case 'task-reviewer':
      return 'Task Reviewer'
    case 'handoff-writer':
      return 'Handoff Writer'
    case 'scout':
      return 'Scout'
    default:
      return role
  }
}

function taskStatus(
  stage: EpicStage,
  events: readonly EpicEvent[],
  taskId: string
): TaskDashboardStatus {
  switch (stage) {
    case 'awaiting_task_approval':
      return taskEvents(events, 'task_revised', taskId).length > 0
        ? 'refinement'
        : 'initial-review'
    case 'revising_task':
      return 'refinement'
    case 'awaiting_task_review':
      return 'awaiting-review'
    case 'acceptance_planning_failed':
    case 'escalating':
      return 'failed'
    case 'planning_acceptance':
    case 'verifying_acceptance':
    case 'finalizing_report':
    case 'implementing':
    case 'running_fast_checks':
    case 'repairing_fast_checks':
    case 'running_full_checks':
    case 'repairing_full_checks':
    case 'starting_dev_server':
    case 'running_browser_smoke':
    case 'repairing_browser_smoke':
    case 'reviewing':
    case 'repairing_review':
      return 'in-progress'
    default:
      throw new Error(`Unsupported current-task stage: ${stage}`)
  }
}

function currentTask(
  input: DashboardProjectionInput,
  state: DashboardRunState,
  tasks: readonly EpicTask[],
  nowMs: number
): CurrentTaskDashboardState | undefined {
  if (!TASK_STAGES.has(state.stage) || tasks.length === 0) {
    return undefined
  }
  const index = nonNegativeInteger(state.currentTaskIndex, 'currentTaskIndex')
  const task = tasks[index]
  if (task === undefined) {
    throw new Error(`currentTaskIndex must refer to an existing task.`)
  }
  const taskId = task.id
  const activeAgentRuns = input.activeAgentRuns ?? []
  return {
    id: taskId,
    index: index + 1,
    totalTasks: tasks.length,
    name: linkedFile(currentTaskArtifactPath(state), task.title),
    status: taskStatus(state.stage, input.events, taskId),
    agentTimeMs: taskAgentTimeMs(input.events, activeAgentRuns, taskId, nowMs),
    attempt: input.boundary.task?.state === 'planningAcceptance' || input.boundary.task?.state === 'acceptancePlanningFailed'
      ? { current: 0 }
      : taskAttempt(input.events, taskId),
    criteria: criteriaProgress(task, state.stage, input.verificationRecord),
    ...(taskAgentName(activeAgentRuns, taskId) === undefined
      ? {}
      : { agent: taskAgentName(activeAgentRuns, taskId) }),
    ...(taskDiff(input.events, taskId) === undefined
      ? {}
      : { diff: taskDiff(input.events, taskId) }),
  }
}

export function projectDashboardState(
  input: DashboardProjectionInput
): DashboardProjection {
  // Dispatch persists its next checkpoint only after the operation settles.
  // During a retry the previous report can coexist with a newer live cycle.
  const resumingReview = input.boundary.stage === 'awaiting_task_review' &&
    input.activeOperation === true
  const state: DashboardRunState = {
    ...input.domain,
    stage: resumingReview ? 'verifying_acceptance' : input.boundary.stage,
    createdAt: input.metadata.createdAt,
    updatedAt: input.metadata.updatedAt,
    ...(input.boundary.pendingHumanAction === undefined
      ? {}
      : { pendingHumanAction: input.boundary.pendingHumanAction }),
  }
  const nowMs = timestampMs(input.now ?? input.metadata.updatedAt, 'now')
  const terminal = ['completed', 'failed'].includes(state.stage)
  if (terminal && input.completedAt === undefined) {
    throw new Error('Terminal epics require completedAt.')
  }
  if (!terminal && input.completedAt !== undefined) {
    throw new Error('Only terminal epics may have completedAt.')
  }

  const completedAt = input.completedAt
  if (completedAt !== undefined) {
    timestampMs(completedAt, 'completedAt')
  }
  const tasks = state.tasks ?? []
  const criteriaTotal = tasks.reduce(
    (total, task) => total + task.acceptanceCriteria.length,
    0
  )
  const completedTasks = completedTaskCount(state, tasks)
  const activeTask = currentTask(input, state, tasks, nowMs)
  const reportedTasks = activeTask ? tasks.slice(0, completedTasks) : tasks
  const criteriaCompleted = reportedPasses(input.events, reportedTasks) +
    (activeTask?.criteria.passed ?? 0)
  const taskProgress = progress(completedTasks, tasks.length)
  const epic: EpicDashboardState = {
    id: state.epicId,
    runDirectory: join(
      state.repositoryRoot,
      '.pi',
      'epics',
      'runs',
      state.epicId
    ),
    name: state.epic,
    status: dashboardStatus(state),
    startedAt: state.createdAt,
    ...(completedAt === undefined ? {} : { completedAt }),
    agentTimeMs: agentTimeMs(input.events, input.activeAgentRuns ?? [], nowMs),
    tasks: taskProgress,
    criteria: progress(criteriaCompleted, criteriaTotal),
    tokens: tokenUsage(input.events),
  }

  return {
    epic,
    pipeline: projectPipelineState(
      input.events,
      input.activeAgentRuns ?? [],
      input.agentProfiles,
      nowMs
    ),
    actionRequired: actionRequired(
      state,
      input.activeOperation === true,
      input.boundary.task?.failureReason ?? input.boundary.failureDiagnostics?.reason,
      input.boundary.task?.state,
      input.boundary.recoveryDiagnostics,
      input.verificationRecord
    ),
    currentTask: activeTask,
  }
}
