import { arr, compile, int, obj, type Static } from '@earendil-works/pi-schema'
import {
  criterionSchema,
  type VerificationPlan,
} from './verification-contract.ts'
import {
  PlanValidationError,
  validateSubmittedPlan,
  type PlanValidationIssue,
} from './verification-plan.ts'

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
export interface PlanSubmission {
  callId: string
  issues: PlanValidationIssue[]
  accepted: boolean
}
export interface AcceptancePlanOutcome {
  submissions: PlanSubmission[]
  plan?: VerificationPlan
  exhausted: boolean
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

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Shared lifecycle accounting includes Pi's pre-execution schema rejections. */
export class AcceptancePlanSession {
  private readonly pending = new Map<string, unknown>()
  private readonly seen = new Set<string>()
  private readonly result: AcceptancePlanOutcome = {
    submissions: [],
    exhausted: false,
  }
  readonly context: AcceptancePlanContext
  constructor(context: AcceptancePlanContext) {
    validateAcceptancePlanContext(context)
    this.context = context
  }
  validate(value: unknown): VerificationPlan {
    return validateSubmittedPlan(
      value,
      this.context.criteria,
      this.context.criterionVersion,
      this.context.scenarioVersion
    )
  }
  validateCall(callId: string): VerificationPlan {
    if (!this.pending.has(callId))
      throw new Error('Plan submission has no active tool call.')
    return this.validate(this.pending.get(callId))
  }
  snapshot(): AcceptancePlanOutcome {
    return structuredClone(this.result)
  }
  get terminal(): boolean {
    return (
      !!this.result.plan || this.result.exhausted || !!this.result.protocolError
    )
  }
  observe(event: Record<string, unknown>): void {
    if (event.toolName !== acceptancePlanToolName) return
    if (
      event.type !== 'tool_execution_start' &&
      event.type !== 'tool_execution_end'
    )
      return
    const id = event.toolCallId
    if (typeof id !== 'string' || !id) {
      this.result.protocolError =
        'Acceptance submission is missing its tool call ID.'
      return
    }
    if (event.type === 'tool_execution_start') {
      if (this.terminal || this.seen.has(id) || this.pending.size > 0) {
        this.result.protocolError =
          'Duplicate, concurrent, or post-terminal acceptance submission.'
        return
      }
      this.seen.add(id)
      this.pending.set(id, event.args)
      return
    }
    if (!this.pending.has(id) || this.result.protocolError) {
      this.result.protocolError ??=
        'Acceptance submission result has no matching call.'
      return
    }
    const args = this.pending.get(id)
    this.pending.delete(id)
    let issues: PlanValidationIssue[] = []
    let plan: VerificationPlan | undefined
    try {
      plan = this.validate(args)
    } catch (error) {
      if (!(error instanceof PlanValidationError)) throw error
      issues = error.issues
    }
    const result = object(event.result) ? event.result : undefined
    const details =
      result && object(result.details) ? result.details : undefined
    if (
      plan &&
      event.isError === false &&
      details?.kind === acceptancePlanResultKind
    ) {
      const submitted = this.validate(details.plan)
      if (JSON.stringify(submitted) !== JSON.stringify(plan)) {
        this.result.protocolError =
          'Acceptance submission result changed the submitted plan.'
        return
      }
      this.result.plan = submitted
    } else if (plan) {
      issues = [
        {
          path: '$',
          code: 'submission_error',
          message:
            'Plan submission did not return a successful validated tool result.',
        },
      ]
    }
    this.result.submissions.push({
      callId: id,
      issues,
      accepted: !!this.result.plan,
    })
    this.result.exhausted =
      !this.result.plan &&
      this.result.submissions.length >= this.context.maxSubmissions
  }
  finish(): AcceptancePlanOutcome {
    if (this.pending.size)
      this.result.protocolError =
        'Acceptance submission ended before its tool result.'
    return this.snapshot()
  }
}
