import {
  AcceptancePlanSession,
  type AcceptancePlanContext,
  type AcceptancePlanOutcome,
} from './acceptance-plan-session.ts'
import { implementationContract } from './implementer-submission.ts'
import {
  resolveSubmission,
  type SubmissionContext,
  type Submitted,
} from './submission-invocation.ts'
import {
  SubmissionSession,
  type SubmissionAttempt,
} from './submission-session.ts'
import type { ImplementerResult } from './types.ts'

export interface SubmissionOptions {
  submission?: SubmissionContext
  browserSmoke?: boolean
  reportableCommands?: string[]
  acceptancePlan?: AcceptancePlanContext
}
export interface SubmissionOutput {
  submission?: Submitted
  implementation?: ImplementerResult
  acceptancePlan?: AcceptancePlanOutcome
}
export type AttemptListener = (
  attempt: SubmissionAttempt,
  number: number
) => void

/** Select one result channel. Acceptance planning handles exhaustion in its workflow. */
export function submissionCollector(
  options: SubmissionOptions | undefined,
  notify: AttemptListener | undefined
) {
  if (!options) return
  const { submission, browserSmoke, acceptancePlan } = options
  if (
    [submission, browserSmoke, acceptancePlan].filter((v) => v !== undefined)
      .length > 1
  )
    throw new Error('Expected only one submission context.')
  if (acceptancePlan) {
    const session = new AcceptancePlanSession(acceptancePlan)
    return {
      get terminal() {
        return session.terminal
      },
      observe(event: Record<string, unknown>) {
        const attempt = session.observe(event)
        if (attempt) notify?.(attempt, session.attemptCount)
      },
      finish() {
        session.finish()
        return undefined
      },
      snapshot(): SubmissionOutput {
        return { acceptancePlan: session.snapshot() }
      },
    }
  }
  if (browserSmoke !== undefined)
    return collect(
      new SubmissionSession(implementationContract(browserSmoke, options.reportableCommands)),
      (implementation) => ({ implementation }),
      notify
    )
  if (submission)
    return collect(
      new SubmissionSession(resolveSubmission(submission)),
      (value) => ({ submission: { kind: submission.kind, value } }),
      notify
    )
}
function collect<T>(
  session: SubmissionSession<T>,
  output: (value: T) => SubmissionOutput,
  notify: AttemptListener | undefined
) {
  return {
    get terminal() {
      return session.terminal
    },
    observe(event: Record<string, unknown>) {
      const attempt = session.observe(event)
      if (attempt) notify?.(attempt, session.submissions.length)
    },
    finish: () => session.finish(),
    snapshot: () => (session.value ? output(session.value) : {}),
  }
}
