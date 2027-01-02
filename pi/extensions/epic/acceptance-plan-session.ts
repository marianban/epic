import {
  SubmissionSession,
  type SubmissionContract,
  type SubmissionAttempt,
} from './submission-session.ts'
import { verificationPlanSchema } from './verification-contract.ts'
import { PlanValidationError } from './plan-validation-error.ts'
import { submissionIssues } from './submission-diagnostics.ts'
import {
  AcceptanceDraft,
  draftToolNames,
  finalSchema,
  type DraftTool,
} from './acceptance-draft.ts'
import {
  arr,
  compile,
  int,
  obj,
  opt,
  type Static,
} from '@earendil-works/pi-schema'
import {
  criterionSchema,
  type VerificationPlan,
} from './verification-contract.ts'

const contextSchema = obj({
  draft: opt(verificationPlanSchema),
  criteria: arr(criterionSchema),
  criterionVersion: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  scenarioVersion: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  maxSubmissions: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
})
const contextValidator = compile(contextSchema)
export type AcceptancePlanContext = Static<typeof contextSchema>
export function validateAcceptancePlanContext(
  value: unknown
): AcceptancePlanContext {
  if (!contextValidator.check(value))
    throw new Error(
      `Invalid acceptance plan context: ${JSON.stringify(contextValidator.errors(value))}`
    )
  return value
}
export type PlanSubmission = SubmissionAttempt
export interface AcceptancePlanOutcome {
  draft?: VerificationPlan
  submissions: PlanSubmission[]
  plan?: VerificationPlan
  exhausted: boolean
  lastRejection?: { args: unknown; issues: SubmissionAttempt['issues'] }
  protocolError?: string
}
export type OnPlanSubmission = (
  submission: PlanSubmission,
  attempt: number,
  stdoutLogPath: string
) => Promise<void>
export interface AcceptancePlanInvocation {
  context: AcceptancePlanContext
  onSubmission: OnPlanSubmission
}
export const acceptancePlanToolName = 'submit_acceptance_plan'
export const acceptancePlanResultKind = 'acceptance_plan_submission'

export function acceptanceContract(
  context: AcceptancePlanContext,
  draft: AcceptanceDraft
): SubmissionContract<VerificationPlan> {
  validateAcceptancePlanContext(context)
  return {
    toolName: acceptancePlanToolName,
    description:
      'Submit the current draft with {}. Correct any coverage gaps with draft tools before resubmitting.',
    schema: finalSchema,
    constrainedSampling: false,
    maxSubmissions: context.maxSubmissions,
    validate: (args) => draft.submit(args),
    diagnosticInput: (args) => draft.diagnosticInput(args),
    acknowledgement: (plan) => ({ kind: acceptancePlanResultKind, plan }),
  }
}
export class AcceptancePlanSession {
  private readonly session: SubmissionSession<VerificationPlan>
  private protocolError?: string
  private readonly draft: AcceptanceDraft
  private readonly edits = new Set<string>()
  private editedSinceRejection = false
  private pending?: { tool: DraftTool; id: string; args: unknown }
  constructor(context: AcceptancePlanContext) {
    this.draft = new AcceptanceDraft(context)
    this.session = new SubmissionSession(
      acceptanceContract(context, this.draft)
    )
  }
  get attemptCount() {
    return this.session.submissions.length
  }
  get terminal() {
    return this.session.terminal || !!this.protocolError
  }
  observe(event: Record<string, unknown>) {
    if (this.protocolError) return
    try {
      const tool = draftToolNames.find((name) => name === event.toolName)
      if (
        tool &&
        (event.type === 'tool_execution_start' ||
          event.type === 'tool_execution_end')
      ) {
        const id = event.toolCallId
        if (typeof id !== 'string' || !id)
          throw new Error('Invalid draft call ID.')
        if (event.type === 'tool_execution_start') {
          if (
            this.pending ||
            this.edits.has(id) ||
            (!this.session.terminal && !this.session.awaitingSubmission)
          )
            throw new Error('Duplicate or concurrent draft edit.')
          this.edits.add(id)
          this.pending = { id, tool, args: structuredClone(event.args) }
          return
        }
        if (this.pending?.id !== id || this.pending.tool !== tool)
          throw new Error('Unmatched draft result.')
        const { args } = this.pending
        this.pending = undefined
        if (event.isError === true) return
        const edit = this.draft.prepare(tool, args)
        const result = event.result
        if (
          this.session.terminal ||
          event.isError !== false ||
          !result ||
          typeof result !== 'object' ||
          JSON.stringify(Reflect.get(result, 'details')) !==
            JSON.stringify(edit.details)
        )
          throw new Error('Invalid draft acknowledgement.')
        edit.commit()
        this.editedSinceRejection = !!this.session.lastRejection
        return
      }
      if (this.pending && event.toolName === acceptancePlanToolName)
        throw new Error('Concurrent submission and draft edit.')
      const attempt = this.session.observe(event)
      if (attempt) this.editedSinceRejection = false
      return attempt
    } catch (error) {
      this.protocolError = (error as Error).message
    }
  }
  private recoveryIssues(draft: VerificationPlan) {
    if (!this.editedSinceRejection) return this.session.lastRejection?.issues
    try {
      this.draft.submit({})
    } catch (error) {
      if (!(error instanceof PlanValidationError)) throw error
      return submissionIssues(error, draft)
    }
    return [
      {
        path: '$',
        code: 'missing_submission',
        message: 'Submit the updated draft with submit_acceptance_plan({}).',
      },
    ]
  }
  snapshot(): AcceptancePlanOutcome {
    const draft = this.draft.snapshot()
    const issues = this.recoveryIssues(draft)
    return structuredClone({
      submissions: this.session.submissions,
      draft,
      lastRejection: issues && { args: draft, issues },
      exhausted: this.session.exhausted,
      plan: this.session.value,
      protocolError: this.protocolError,
    })
  }
  finish() {
    try {
      if (this.pending)
        throw new Error('Draft edit ended before its tool result.')
      this.session.finish()
    } catch (error) {
      this.protocolError ??= (error as Error).message
    }
    return this.snapshot()
  }
}
