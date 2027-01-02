import {
  RejectedSubmissions,
  type SubmissionRepeat,
} from './submission-retries.ts'
import { correctedSubmission } from './submission-examples.ts'
import type { Schema } from '@earendil-works/pi-schema'
import type { PlanValidationIssue } from './plan-validation-error.ts'
import { submissionIssues } from './submission-diagnostics.ts'

export interface SubmissionContract<T> {
  toolName: string
  description: string
  schema: Schema
  constrainedSampling: false | { type: 'json_schema'; strict: 'prefer' }
  maxSubmissions: number
  validate(value: unknown): T
  /** Stateful tools can submit data held outside the tool arguments. */
  diagnosticInput?(args: unknown): unknown
  acknowledgement(value: T): Record<string, unknown>
}
export interface SubmissionAttempt {
  callId: string
  issues: PlanValidationIssue[]
  accepted: boolean
  repeat?: SubmissionRepeat
}
/** Both Pi and the parent independently validate the original, uncoerced call. */
export class SubmissionSession<T> {
  readonly contract: SubmissionContract<T>
  private pending?: { id: string; args: unknown }
  private readonly rejected = new RejectedSubmissions()
  private readonly seen = new Set<string>()
  readonly submissions: SubmissionAttempt[] = []
  lastRejection?: { args: unknown; issues: PlanValidationIssue[] }
  value?: T
  constructor(contract: SubmissionContract<T>) {
    this.contract = contract
    if (
      contract.maxSubmissions !== Infinity &&
      (!Number.isSafeInteger(contract.maxSubmissions) ||
        contract.maxSubmissions < 1)
    )
      throw new Error('Invalid submission allowance.')
  }
  get exhausted() {
    return (
      !this.value && this.submissions.length >= this.contract.maxSubmissions
    )
  }
  get terminal() {
    return !!this.value || this.exhausted
  }
  get awaitingSubmission() {
    return !this.terminal && !this.pending
  }
  private rejection(error: unknown, value: unknown) {
    const args = this.contract.diagnosticInput
      ? this.contract.diagnosticInput(value)
      : value
    const issues = submissionIssues(error, args)
    const repeat = this.rejected.compare(
      { args, issues },
      this.lastRejection,
      this.submissions.length
    )
    return { args, issues, repeat }
  }
  validate(value: unknown) {
    try {
      return this.contract.validate(value)
    } catch (error) {
      const { issues: errors, repeat } = this.rejection(error, value)
      const remaining =
        this.contract.maxSubmissions - this.submissions.length - 1
      throw new Error(
        JSON.stringify({
          issues: errors,
          repeat,
          exampleSubmission:
            repeat && remaining > 0
              ? correctedSubmission(this.contract, value, errors)
              : undefined,
          remainingCorrections: Number.isFinite(remaining) ? remaining : null,
        }),
        { cause: error }
      )
    }
  }
  validateCall(id: string) {
    if (this.terminal) throw new Error('Post-terminal submission.')
    if (this.pending?.id !== id)
      throw new Error('Submission has no matching call.')
    return this.validate(this.pending.args)
  }
  observe(event: Record<string, unknown>): SubmissionAttempt | undefined {
    if (
      event.type !== 'tool_execution_start' &&
      event.type !== 'tool_execution_end'
    )
      return
    if (event.toolName !== this.contract.toolName) {
      if (
        typeof event.toolName === 'string' &&
        event.toolName.startsWith('submit_')
      )
        throw new Error('Unexpected submission tool ' + event.toolName)
      return
    }
    const id = event.toolCallId
    if (typeof id !== 'string' || !id)
      throw new Error('Invalid submission call ID.')
    if (event.type === 'tool_execution_start') {
      if (this.pending || this.seen.has(id))
        throw new Error('Duplicate or concurrent submission.')
      this.seen.add(id)
      this.pending = { id, args: structuredClone(event.args) }
      return
    }
    if (this.pending?.id !== id)
      throw new Error('Submission result has no matching call.')
    const { args } = this.pending
    this.pending = undefined
    // Pi emits start and end events even for calls skipped after an abort.
    if (this.terminal) {
      const result = event.result
      const content =
        result && typeof result === 'object' && 'content' in result
          ? result.content
          : undefined
      if (
        event.isError !== true ||
        event.durationMs !== undefined ||
        !Array.isArray(content) ||
        content.length !== 1 ||
        content[0]?.type !== 'text' ||
        content[0]?.text !== 'Operation aborted'
      )
        throw new Error('Post-terminal submission was not canceled.')
      return
    }
    let repeat: SubmissionRepeat | undefined
    let rejectedInput = args
    let errors: PlanValidationIssue[] = []
    if (event.isError === true) {
      try {
        this.contract.validate(args)
        errors = [
          {
            path: '$',
            code: 'submission_error',
            message: 'Tool execution failed.',
          },
        ]
      } catch (error) {
        const rejection = this.rejection(error, args)
        errors = rejection.issues
        repeat = rejection.repeat
        rejectedInput = rejection.args
        this.rejected.remember(rejectedInput, this.submissions.length + 1)
      }
    } else {
      const value = this.contract.validate(args)
      const result = event.result
      const details =
        result &&
        typeof result === 'object' &&
        'details' in result &&
        result.details
      if (event.isError !== false || !details || typeof details !== 'object')
        throw new Error('Invalid submission acknowledgement.')
      for (const [key, expected] of Object.entries(
        this.contract.acknowledgement(value)
      )) {
        if (
          JSON.stringify(Reflect.get(details, key)) !== JSON.stringify(expected)
        )
          throw new Error(
            'Invalid submission acknowledgement. Result changed the submitted ' +
              key +
              '.'
          )
      }
      this.value = value
    }
    const attempt = {
      callId: id,
      accepted: !!this.value,
      issues: errors,
      ...(repeat && { repeat }),
    }
    this.lastRejection = attempt.accepted
      ? undefined
      : { args: rejectedInput, issues: errors }
    this.submissions.push(attempt)
    return attempt
  }
  finish() {
    if (this.pending)
      throw new Error('Submission ended before its tool result.')
    if (!this.value)
      return this.exhausted
        ? this.contract.toolName +
            ' exhausted corrections: ' +
            this.submissions
              .at(-1)
              ?.issues.map((i) => i.message)
              .join('; ')
        : 'Agent finished without a successful ' +
            this.contract.toolName +
            ' call.'
  }
}
