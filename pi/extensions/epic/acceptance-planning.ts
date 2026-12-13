import { randomUUID } from 'node:crypto'
import type { AgentRunResult } from './agents.ts'
import type {
  AcceptancePlanInvocation,
  AcceptancePlanOutcome,
} from './acceptance-plan-session.ts'
import type { EpicClock, EpicDomainState } from './types.ts'
import type {
  TaskVerificationRecord,
  VerificationPlan,
} from './verification-types.ts'
import {
  PlanValidationError,
  scenarioPlanningPrompt,
  validateVerificationPlan,
  validateSubmittedPlan,
  type PlanValidationIssue,
} from './verification-plan.ts'

export type PlanningFailureCategory =
  'invalid_output' | 'invocation' | 'storage' | 'criteria' | 'interrupted'

export class AcceptancePlanningError extends Error {
  readonly category: PlanningFailureCategory
  readonly attempts: number
  readonly issues: PlanValidationIssue[]
  constructor(
    category: PlanningFailureCategory,
    attempts: number,
    reason: string,
    issues: PlanValidationIssue[]
  ) {
    super(`Acceptance planning failed after ${attempts} attempt(s): ${reason}`)
    this.name = 'AcceptancePlanningError'
    this.category = category
    this.attempts = attempts
    this.issues = issues
  }
}

export interface AcceptancePlanningDependencies {
  clock: EpicClock
  retryLimit: number
  repairLimit: number
  initialize(): Promise<TaskVerificationRecord>
  write(record: TaskVerificationRecord): Promise<void>
  persistPlan(plan: VerificationPlan): Promise<string>
  run(
    prompt: string,
    invocationId: string,
    planning: AcceptancePlanInvocation
  ): Promise<AgentRunResult>
  event(
    type: string,
    timestamp: string,
    payload: Record<string, unknown>
  ): Promise<void>
}

async function retryMissingSubmission(
  retryLimit: number,
  runSession: (retry: number) => Promise<AcceptancePlanOutcome>
): Promise<AcceptancePlanOutcome> {
  for (let retry = 0; ; retry++) {
    const outcome = await runSession(retry)
    if (
      outcome.plan ||
      outcome.protocolError ||
      outcome.exhausted ||
      outcome.submissions.length > 0
    )
      return outcome
    if (retry === retryLimit)
      throw new AcceptancePlanningError(
        'invalid_output',
        0,
        `No successful submit_acceptance_plan submission was received. Used ${retry} of ${retryLimit} automatic retries.`,
        []
      )
  }
}

/** Plan corrections have their own bounded batch, independent of verification allowances. */
export async function prepareAcceptancePlan(
  state: EpicDomainState,
  dependencies: AcceptancePlanningDependencies
): Promise<EpicDomainState> {
  const { clock, repairLimit, retryLimit } = dependencies
  if (!Number.isSafeInteger(retryLimit) || retryLimit < 0)
    throw new Error(
      'Acceptance planning retry limit must be a non-negative safe integer.'
    )
  if (
    !Number.isSafeInteger(repairLimit) ||
    repairLimit < 0 ||
    repairLimit >= Number.MAX_SAFE_INTEGER
  )
    throw new Error(
      'Acceptance planning repair limit must be a non-negative safe integer.'
    )
  const batchId = randomUUID()
  const task = state.tasks?.[state.currentTaskIndex]
  if (!task)
    throw new AcceptancePlanningError(
      'criteria',
      0,
      'Current task is missing.',
      []
    )
  let attempts = 0
  let category: PlanningFailureCategory = 'storage'
  let reference: Record<string, unknown> = {}
  const emit = (type: string, payload: Record<string, unknown>) =>
    dependencies.event(type, clock.now(), {
      batchId,
      taskId: task.id,
      attempt: attempts,
      ...reference,
      ...payload,
    })
  try {
    const record = await dependencies.initialize()
    category = 'criteria'
    if (
      record.taskId !== task.id ||
      JSON.stringify(task.acceptanceCriteria) !==
        JSON.stringify(record.criteria.map((criterion) => criterion.text))
    )
      throw new Error(
        'Approved task criteria changed. Acceptance planning requires the frozen approved criteria.'
      )
    if (record.plan) {
      validateVerificationPlan(
        record.plan,
        record.criteria,
        record.criterionVersion
      )
      if (
        record.plan.version !== record.plans.length ||
        JSON.stringify(record.plans.at(-1)?.plan) !==
          JSON.stringify(record.plan)
      )
        throw new Error(
          'Persisted acceptance plan does not match its version history.'
        )
    } else {
      const context = {
        criteria: record.criteria,
        criterionVersion: record.criterionVersion,
        scenarioVersion: record.plans.length + 1,
        maxSubmissions: repairLimit + 1,
      }
      const initialPrompt = scenarioPlanningPrompt(
        record.criteria,
        record.criterionVersion,
        context.scenarioVersion
      )
      const runSession = async (retry: number) => {
        const invocationId = randomUUID()
        reference = { retry, invocationId }
        category = 'storage'
        await emit(
          retry === 0
            ? 'acceptance_plan_batch_started'
            : 'acceptance_plan_retry_started',
          { repairLimit, retryLimit }
        )
        category = 'invocation'
        const prompt =
          retry === 0
            ? initialPrompt
            : initialPrompt +
              '\nYour previous session ended without calling submit_acceptance_plan. Call submit_acceptance_plan with the complete plan. JSON in a final response does not submit a plan.'
        const run = await dependencies.run(prompt, invocationId, {
          context,
          onSubmission: async (submission, attempt, stdoutLogPath) => {
            attempts = attempt
            reference = { retry, invocationId, stdoutLogPath }
            try {
              await emit('acceptance_plan_attempt_started', {
                repairLimit,
                callId: submission.callId,
              })
              if (!submission.accepted)
                await emit('acceptance_plan_attempt_rejected', {
                  category: 'invalid_output',
                  callId: submission.callId,
                  issues: submission.issues,
                })
            } catch (error) {
              category = 'storage'
              throw error
            }
          },
        })
        reference = { retry, invocationId, stdoutLogPath: run.stdoutLogPath }
        if (run.exitCode !== 0)
          throw new Error(
            `Verifier invocation failed: ${run.failureReason ?? (run.stderr || `exit code ${run.exitCode}`)}`
          )
        const outcome = run.acceptancePlan
        if (!outcome)
          throw new Error('Planner did not return submission accounting.')
        attempts = outcome.submissions.length
        return outcome
      }
      const outcome = await retryMissingSubmission(retryLimit, runSession)
      const issues = outcome.submissions.at(-1)?.issues ?? []
      if (!outcome.plan || outcome.protocolError || outcome.exhausted)
        throw new AcceptancePlanningError(
          'invalid_output',
          attempts,
          outcome.protocolError ??
            (issues.length
              ? issues
                  .map((issue) => `${issue.path}: ${issue.message}`)
                  .join('\n')
              : 'No successful submit_acceptance_plan submission was received.'),
          issues
        )
      if (
        attempts < 1 ||
        attempts > context.maxSubmissions ||
        outcome.submissions.filter((submission) => submission.accepted)
          .length !== 1 ||
        !outcome.submissions.at(-1)?.accepted
      )
        throw new AcceptancePlanningError(
          'invalid_output',
          attempts,
          'Invalid acceptance submission accounting.',
          []
        )
      category = 'invalid_output'
      const plan = validateSubmittedPlan(
        outcome.plan,
        record.criteria,
        record.criterionVersion,
        context.scenarioVersion
      )
      category = 'storage'
      const artifact = await dependencies.persistPlan(plan)
      record.plan = plan
      record.plans.push({ plan, artifact })
      await dependencies.write(record)
      await emit('acceptance_plan_accepted', {
        artifact,
        scenarioVersion: plan.version,
      })
    }
    return {
      ...state,
      failureReason: undefined,
      lastVerificationReportPath: undefined,
      verificationReadiness: undefined,
    }
  } catch (error) {
    const failure =
      error instanceof AcceptancePlanningError
        ? error
        : new AcceptancePlanningError(
            category,
            attempts,
            error instanceof Error ? error.message : String(error),
            error instanceof PlanValidationError ? error.issues : []
          )
    try {
      await emit('acceptance_plan_failed', {
        category: failure.category,
        issues: failure.issues,
        reason: failure.message,
        exhausted:
          failure.category === 'invalid_output' && attempts >= repairLimit + 1,
      })
    } catch (persistenceError) {
      throw new AcceptancePlanningError(
        'storage',
        attempts,
        `${failure.message}; could not persist planning failure: ${persistenceError instanceof Error ? persistenceError.message : String(persistenceError)}`,
        failure.issues
      )
    }
    throw failure
  }
}
