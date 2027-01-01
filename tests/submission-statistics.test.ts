import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'
import { SubmissionMeter } from '../pi/extensions/epic/submission-metrics.ts'
import {
  submissionReport,
  submissionStats,
} from '../pi/extensions/epic/submission-report.ts'
import type { EpicEvent } from '../pi/extensions/epic/types.ts'

function finished(role: string, fields: Record<string, unknown>): EpicEvent {
  return {
    id: 'event',
    epicId: 'run',
    timestamp: '2027-01-01T10:00:00Z',
    stage: 'verifying_acceptance',
    type: 'agent_finished',
    payload: { role, ...fields },
  }
}

test('the parent measures only completed structured calls, with retry gaps and example recovery', () => {
  let time = 0
  const meter = new SubmissionMeter({ now: () => 'unused', nowMs: () => time })
  const collector = new AgentOutputCollector({
    submissionMeter: meter,
    submission: {
      kind: 'review',
      context: { findings: [], targetId: undefined },
    },
  })
  const review = {
    passed: true,
    summary: 'private text',
    findings: [],
    acceptanceCriteria: [],
    reconciliation: [],
  }
  const rejected = {
    ...review,
    reconciliation: [
      { id: 'old', disposition: 'not_assessed', reason: 'Reviewed' },
    ],
  }
  function call(id: string, tool: string, args: unknown, accepted: boolean) {
    const event = { toolName: tool, toolCallId: id }
    collector.append(
      Buffer.from(
        JSON.stringify({ ...event, type: 'tool_execution_start', args }) + '\n'
      )
    )
    time += 25
    collector.append(
      Buffer.from(
        JSON.stringify({
          ...event,
          type: 'tool_execution_end',
          isError: !accepted,
          result: { details: { kind: tool } },
        }) + '\n'
      )
    )
  }
  call('1', 'submit_review', rejected, false)
  time = 500
  call('read', 'read', {}, false)
  time = 1025
  call('2', 'submit_review', rejected, false)
  time = 3050
  call('3', 'submit_review', review, true)
  assert.ok(collector.finish().submission)
  assert.deepEqual(meter.eventFields().submissionMetrics, {
    tool: 'submit_review',
    attempts: 3,
    accepted: true,
    exhausted: false,
    retryMs: 3000,
    identical: 1,
    unchanged: 0,
    exampleRetries: 2,
    exampleRecoveries: 1,
    errorCodes: { disposition_coverage: 2 },
  })
  assert.doesNotMatch(
    JSON.stringify(meter.eventFields()),
    /private text|Reviewed/
  )
  const report = submissionReport([finished('reviewer', meter.eventFields())])
  assert.match(report, /3 calls, 2 rejected, 2 retries.*3s/)
  assert.match(report, /1\/2 \(50%\).*disposition_coverage.*× 2/)
})

test('the report separates roles and tools, excludes unmeasured events and averages only successful sessions', () => {
  const clean = {
    tool: 'submit_plan',
    attempts: 1,
    accepted: true,
    exhausted: false,
    retryMs: 0,
    identical: 0,
    unchanged: 0,
    exampleRetries: 0,
    exampleRecoveries: 0,
    errorCodes: {},
  }
  const event = (role: string, overrides: Partial<typeof clean>) =>
    finished(role, { submissionMetrics: { ...clean, ...overrides } })
  const events = [
    finished('planner', {}),
    event('planner', {}),
    event('planner', { attempts: 2, retryMs: 1500 }),
    event('planner', {
      attempts: 3,
      retryMs: 2000,
      unchanged: 1,
      accepted: false,
      exhausted: true,
      errorCodes: { required: 4 },
    }),
    event('plan-reviewer', {}),
    event('reviewer', { tool: 'submit_review' }),
    event('reviewer', { tool: 'submit_source_review', accepted: false }),
  ]
  const rows = submissionStats(events)
  assert.equal(rows.length, 4)
  assert.equal(rows[0].sessions, 3)
  assert.equal(rows[0].exhausted, 1)
  assert.equal(rows[0].unchanged, 1)
  assert.equal(rows[0].retryMs, 3500)
  assert.match(
    submissionReport(events),
    /planner .*submit_plan.*1\/3 \(33%\).*4\/6 \(67%\).*3 \| 0.50 \| 1/
  )
  assert.match(
    submissionReport([]),
    /No structured submission statistics recorded/
  )
  assert.throws(
    () => submissionStats([finished('planner', { submissionMetrics: {} })]),
    /Invalid submission metrics/
  )
})
