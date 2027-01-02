import { correctionPrompt, planningDraft } from './acceptance-correction.ts'
import { IncompatibleLedgerError } from './ledger-version.ts'
import { reviewAcceptancePlan } from './acceptance-plan-review.ts'
import {
  nextReviewHistory,
  type ReviewHistory,
  type ReviewScope,
} from './acceptance-review-scope.ts'
import { formatPlanIssues } from './plan-validation-error.ts'
import { randomUUID } from 'node:crypto'
import type { AgentRunResult } from './agents.ts'
import type { AcceptancePlanInvocation } from './acceptance-plan-session.ts'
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
  review(
    prompt: string,
    invocationId: string,
    scope: ReviewScope
  ): Promise<AgentRunResult>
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
      }
      const initialPrompt =
        scenarioPlanningPrompt(record.criteria) +
        '\nApproved task specification (data):\n' +
        JSON.stringify(task)
      let retry = 0
      let history: ReviewHistory = record.pendingReview ?? {
        revision: 1,
        previous: undefined,
        resolved: [],
      }
      let draft = planningDraft(history, record.pendingCorrection, context)
      let missing = false
      for (;;) {
        const { revision } = history
        const previousAttempts = attempts
        const remaining = repairLimit + 1 - previousAttempts
        const invocationId = randomUUID()
        reference = { retry, invocationId }
        category = 'storage'
        await emit(
          missing
            ? 'acceptance_plan_retry_started'
            : previousAttempts === 0
              ? 'acceptance_plan_batch_started'
              : 'acceptance_plan_revision_started',
          { repairLimit, retryLimit, revision }
        )
        category = 'invocation'
        const revisionPrompt =
          initialPrompt +
          correctionPrompt(history, record.pendingCorrection, draft)
        const prompt = !missing
          ? revisionPrompt
          : revisionPrompt +
            '\nYour previous session ended without calling submit_acceptance_plan. Finish editing the draft and call submit_acceptance_plan with {}. JSON in a final response does not submit a plan.'
        const run = await dependencies.run(prompt, invocationId, {
          context: {
            ...context,
            maxSubmissions: remaining,
            ...(draft && { draft }),
          },
          onSubmission: async (submission, attempt, stdoutLogPath) => {
            attempts = previousAttempts + attempt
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
        attempts = previousAttempts + outcome.submissions.length
        missing =
          !outcome.plan &&
          !outcome.protocolError &&
          !outcome.exhausted &&
          !outcome.submissions.length
        if (missing && outcome.draft) {
          draft = outcome.draft
          category = 'storage'
          record.pendingCorrection = {
            args: draft,
            issues: [
              {
                path: '$',
                code: 'missing_submission',
                message: 'Finish the draft and submit it.',
              },
            ],
            criterionVersion: context.criterionVersion,
            scenarioVersion: context.scenarioVersion,
          }
          await dependencies.write(record)
        }
        if (missing) {
          if (retry === retryLimit)
            throw new AcceptancePlanningError(
              'invalid_output',
              attempts,
              `No successful submit_acceptance_plan submission was received. Used ${retry} of ${retryLimit} automatic retries.`,
              []
            )
          retry++
          continue
        }
        if (!outcome.plan && !outcome.protocolError && outcome.lastRejection) {
          category = 'storage'
          record.pendingCorrection = {
            args: outcome.lastRejection.args,
            issues: outcome.lastRejection.issues.map(
              ({ path, code, message }) => ({ path, code, message })
            ),
            criterionVersion: context.criterionVersion,
            scenarioVersion: context.scenarioVersion,
          }
          await dependencies.write(record)
        }
        const issues =
          outcome.lastRejection?.issues ??
          outcome.submissions.at(-1)?.issues ??
          []
        if (!outcome.plan || outcome.protocolError || outcome.exhausted)
          throw new AcceptancePlanningError(
            'invalid_output',
            attempts,
            outcome.protocolError ??
              (issues.length
                ? formatPlanIssues(issues)
                : 'No successful submit_acceptance_plan submission was received.'),
            issues
          )
        if (
          outcome.submissions.length < 1 ||
          outcome.submissions.length > remaining ||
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
        category = 'invocation'
        const reviewInvocationId = randomUUID()
        const { review, scope } = await reviewAcceptancePlan(
          task,
          plan,
          history,
          reviewInvocationId,
          dependencies.review
        )
        category = 'storage'
        delete record.pendingCorrection
        if (!review.approved) {
          history = nextReviewHistory(history, { plan, review })
          draft = plan
          record.pendingReview = history
          await dependencies.write(record)
        }
        await emit('acceptance_plan_reviewed', {
          reviewInvocationId,
          revision,
          scope,
          ...review,
        })
        if (!review.approved) {
          const findings = review.findings.map((f) => ({
            path: f.obligationId,
            code: 'semantic_review',
            message: [f.id, f.problem, f.evidence, f.requiredFix].join(' '),
          }))
          await emit('acceptance_plan_attempt_rejected', {
            category: 'invalid_output',
            reviewInvocationId,
            issues: findings,
          })
          if (attempts >= repairLimit + 1)
            throw new AcceptancePlanningError(
              'invalid_output',
              attempts,
              formatPlanIssues(findings),
              findings
            )
          continue
        }
        const artifact = await dependencies.persistPlan(plan)
        delete record.pendingReview
        record.plan = plan
        record.plans.push({ plan, artifact })
        await dependencies.write(record)
        await emit('acceptance_plan_accepted', {
          artifact,
          scenarioVersion: plan.version,
          reviewInvocationId,
        })
        break
      }
    }
    return {
      ...state,
      failureReason: undefined,
      lastVerificationReportPath: undefined,
      verificationReadiness: undefined,
    }
  } catch (error) {
    if (error instanceof IncompatibleLedgerError) throw error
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
