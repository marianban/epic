import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'
import { BrowserToolMeter } from '../pi/extensions/epic/browser-tool-metrics.ts'
import {
  browserToolReport,
  browserToolStats,
} from '../pi/extensions/epic/browser-tool-report.ts'
import type { EpicEvent } from '../pi/extensions/epic/types.ts'

function session() {
  let time = 0
  let id = 0
  const browserMeter = new BrowserToolMeter({
    now: () => 'unused',
    nowMs: () => time,
  })
  const collector = new AgentOutputCollector({ browserMeter })
  function send(event: unknown) {
    collector.append(Buffer.from(JSON.stringify(event) + '\n'))
  }
  function call(
    toolName: string,
    obligationId: string,
    at: number,
    error?: string
  ) {
    const base = { toolName, toolCallId: String(++id) }
    time = at
    send({ ...base, type: 'tool_execution_start', args: { obligationId } })
    time += 10
    send({
      ...base,
      type: 'tool_execution_end',
      isError: error !== undefined,
      result: {
        content: [
          { type: 'text', text: error ?? 'á' },
          { type: 'image', data: 'private' },
          { type: 'text', text: '' },
        ],
        details: { notes: 'private' },
      },
    })
  }
  function finish(): EpicEvent {
    collector.finish()
    return {
      id: 'test',
      epicId: 'run',
      stage: 'verifying_acceptance',
      timestamp: '2027-01-02T10:00:00Z',
      type: 'agent_finished',
      payload: { role: 'verifier', ...browserMeter.eventFields() },
    }
  }
  return { call, send, finish }
}

test('retries follow the obligation across conclusion tools and count each issue code once per call', () => {
  const s = session()
  const explicit = 'browser_conclude_explicit'
  const error = JSON.stringify({
    accepted: false,
    issues: ['UNKNOWN_PROBE', 'PROPERTY_MISMATCH', 'UNKNOWN_PROBE'].map(
      (code) => ({ code, path: '$', message: 'private' })
    ),
  })
  s.call(explicit, 'A', 0, error)
  s.call(explicit, 'B', 20)
  s.call('browser_verify', 'A', 40)
  s.call(
    'browser_conclude',
    'A',
    1010,
    'Validation failed for tool "browser_conclude"'
  )
  s.call(explicit, 'A', 1020)
  const event = s.finish()
  assert.doesNotMatch(JSON.stringify(event), /private/)
  const [auto, manual, probe] = browserToolStats([event])
  assert.equal(auto.retries, 1)
  assert.equal(auto.retryMs, 1000)
  assert.equal(auto.codes.get('SCHEMA_VALIDATION'), 1)
  assert.equal(manual.calls, 3)
  assert.equal(manual.rejected, 1)
  assert.equal(manual.firstTry, 1)
  assert.equal(manual.retries, 1)
  assert.equal(manual.retryMs, 0)
  assert.equal(manual.codes.get('UNKNOWN_PROBE'), 1)
  assert.equal(manual.codes.get('PROPERTY_MISMATCH'), 1)
  assert.equal(probe.firstTry, 1)
  assert.equal(probe.responseBytes, 2)
  assert.equal(
    probe.inputBytes,
    Buffer.byteLength(JSON.stringify({ obligationId: 'A' }))
  )
  const report = browserToolReport([event])
  assert.match(report, /5 completed calls, 2\/5 \(40%\) rejected/)
  assert.match(report, /browser_conclude_explicit.*1\/2 \(50%\)/)
  assert.match(report, /UNKNOWN_PROBE.*\| 1 \|/)
})

test('only completed browser calls contribute and a new verifier starts fresh', () => {
  const a = session()
  a.call('read', 'A', 0, 'unrelated')
  a.call(
    'browser_verify',
    'A',
    30,
    'Browser verification failed: {"error":"steps[2].intervalMs: missing"}'
  )
  a.call('browser_verify', 'A', 80, 'Operation aborted')
  a.send({
    type: 'tool_execution_start',
    toolName: 'browser_verify',
    toolCallId: 'pending',
    args: { obligationId: 'A' },
  })
  const b = session()
  b.call('browser_verify', 'A', 100)
  b.call('browser_verify', 'A', 200)
  b.call('browser_video_frames', 'A', 300, 'unexpected error')
  const [verify, frames] = browserToolStats([a.finish(), b.finish()])
  assert.equal(verify.calls, 3)
  assert.equal(verify.firstTry, 2)
  assert.equal(verify.retries, 0)
  assert.equal(verify.codes.get('MISSING_INTERVAL'), 1)
  assert.equal(frames.codes.get('TOOL_ERROR'), 1)
})

test('empty metrics add no report and corrupt persisted metrics are surfaced', () => {
  const event = session().finish()
  assert.equal(browserToolReport([event]), '')
  assert.throws(
    () =>
      browserToolReport([
        { ...event, payload: { role: 'verifier', browserToolMetrics: [{}] } },
      ]),
    /Invalid browser tool metrics in event test/
  )
})
