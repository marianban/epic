import {
  SubmissionSession,
  type SubmissionContract,
  type SubmissionAttempt,
} from './submission-session.ts'
import { verificationPlanSchema } from './verification-contract.ts'
import { arr, compile, int, obj, type Static } from '@earendil-works/pi-schema'
import {
  criterionSchema,
  type VerificationPlan,
} from './verification-contract.ts'
import { validateSubmittedPlan } from './verification-plan.ts'

const contextSchema = obj({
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
  context: AcceptancePlanContext
): SubmissionContract<VerificationPlan> {
  validateAcceptancePlanContext(context)
  return {
    toolName: acceptancePlanToolName,
    description:
      'Submit the complete acceptance plan for local validation. Correct field-path errors in this same session. Only successful submission establishes the plan.',
    schema: verificationPlanSchema,
    constrainedSampling: false,
    maxSubmissions: context.maxSubmissions,
    validate: (value) =>
      validateSubmittedPlan(
        value,
        context.criteria,
        context.criterionVersion,
        context.scenarioVersion
      ),
    acknowledgement: (plan) => ({ kind: acceptancePlanResultKind, plan }),
  }
}
export class AcceptancePlanSession {
  private readonly session: SubmissionSession<VerificationPlan>
  private protocolError?: string
  constructor(context: AcceptancePlanContext) {
    this.session = new SubmissionSession(acceptanceContract(context))
  }
  validate(value: unknown) {
    return this.session.contract.validate(value)
  }
  get attemptCount(){return this.session.submissions.length}
  get terminal() {
    return this.session.terminal || !!this.protocolError
  }
  observe(event: Record<string, unknown>) {
    if (this.protocolError) return
    try {
      return this.session.observe(event)
    } catch (error) {
      this.protocolError = (error as Error).message
    }
  }
  snapshot(): AcceptancePlanOutcome {
    return structuredClone({
      submissions: this.session.submissions,
      lastRejection: this.session.lastRejection,
      exhausted: this.session.exhausted,
      plan: this.session.value,
      protocolError: this.protocolError,
    })
  }
  finish() {
    try {
      this.session.finish()
    } catch (error) {
      this.protocolError ??= (error as Error).message
    }
    return this.snapshot()
  }
}
