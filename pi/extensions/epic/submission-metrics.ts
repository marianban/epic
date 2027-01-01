import {
  bool,
  compile,
  int,
  map,
  num,
  obj,
  str,
  type Static,
} from '@earendil-works/pi-schema'
import type { SubmissionAttempt } from './submission-session.ts'
import type { EpicClock } from './types.ts'

const count = int({ minimum: 0 })
const schema = obj({
  tool: str({ pattern: '^submit_[a-z_]+$' }),
  attempts: int({ minimum: 1 }),
  accepted: bool(),
  exhausted: bool(),
  identical: count,
  unchanged: count,
  retryMs: num({ minimum: 0 }),
  exampleRetries: count,
  exampleRecoveries: count,
  errorCodes: map(count),
})
export type SubmissionMetrics = Static<typeof schema>
export const submissionMetricsValidator = compile(schema)

/** One instance per agent invocation. Only completed calls count toward the totals. */
export class SubmissionMeter {
  private readonly clock: EpicClock
  private rejectedAt?: number
  private retryMs = 0
  private example = false
  private metrics?: SubmissionMetrics

  constructor(clock: EpicClock) {
    this.clock = clock
  }

  start() {
    if (this.rejectedAt !== undefined)
      this.retryMs = Math.max(0, this.clock.nowMs() - this.rejectedAt)
  }

  record(tool: string, attempt: SubmissionAttempt, terminal: boolean) {
    if (!this.metrics)
      this.metrics = {
        tool,
        attempts: 0,
        accepted: false,
        exhausted: false,
        identical: 0,
        unchanged: 0,
        retryMs: 0,
        exampleRetries: 0,
        exampleRecoveries: 0,
        errorCodes: {},
      }
    const metrics = this.metrics
    metrics.attempts++
    metrics.accepted = attempt.accepted
    metrics.exhausted = terminal && !attempt.accepted
    metrics.retryMs += this.retryMs
    if (this.example) {
      metrics.exampleRetries++
      if (attempt.accepted) metrics.exampleRecoveries++
    }
    if (attempt.repeat?.kind === 'identical_submission') metrics.identical++
    if (attempt.repeat?.kind === 'unchanged_fields') metrics.unchanged++
    for (const { code } of attempt.issues)
      metrics.errorCodes[code] = (metrics.errorCodes[code] ?? 0) + 1
    this.example = attempt.issues.some((issue) => issue.example !== undefined)
    if (!terminal) this.rejectedAt = this.clock.nowMs()
  }

  eventFields() {
    return this.metrics ? { submissionMetrics: this.metrics } : {}
  }
}
