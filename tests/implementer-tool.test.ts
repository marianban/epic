import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'
import { registerImplementerTools } from '../pi/extensions/epic/implementer-tools.ts'
import { implementerToolName } from '../pi/extensions/epic/implementer-submission.ts'
import { runSubmissionTool } from './submission-tool-fixture.ts'

const result = {
  summary: 'Removed duplicate input handling.',
  checks: ['npm run build'],
}
const devServer = {
  command: 'npm',
  args: ['run', 'dev'],
  url: 'http://localhost:5173/',
  readySelector: 'canvas',
}

for (const browser of [false, true]) {
  test(`Pi accepts only a validated implementation (browser-smoke ${browser})`, async (t) => {
    const valid = browser ? { ...result, devServer } : result
    const invalid = browser
      ? [
          result,
          {
            ...result,
            devServer: { ...devServer, url: 'https://example.com' },
          },
        ]
      : [
          { ...result, checks: [123] },
          { ...result, devServer },
        ]
    const run = await runSubmissionTool(
      t,
      [...invalid, valid].map((args) => [args]),
      implementerToolName,
      (pi) => registerImplementerTools(pi, browser),
      new AgentOutputCollector({ browserSmoke: browser })
    )
    assert.equal(run.requests, 3)
    assert.equal(run.errors.length, 2)
    assert.equal(run.output.failureReason, undefined)
    assert.deepEqual(run.output.implementation, valid)
  })
}

test('empty repair response gets one reminder with the original submission tools and context', async t => {
  const reportableCommands = ['AC5:O1']
  const repair = {
    summary: 'No application changes needed.',
    checks: ['Compared project changes with the task baseline.'],
    devServer,
    suspectedFaultyProbe: { obligationId: 'AC5:O1', evidence: 'Only the probe includes engine artifacts.' },
  }
  const run = await runSubmissionTool(
    t, [{ stopReason: 'stop', text: '' }, [repair]], implementerToolName,
    pi => registerImplementerTools(pi, true, reportableCommands),
    new AgentOutputCollector({ browserSmoke: true, reportableCommands })
  )
  assert.equal(run.requests, 2)
  assert.equal(run.reminders.length, 1)
  assert.match(run.reminders[0], /submit_implementation/)
  const continued = run.inputs[1].messages
  assert.deepEqual(continued.slice(0, run.inputs[0].messages.length), run.inputs[0].messages)
  assert.ok(JSON.stringify(continued.at(-1)).includes(run.reminders[0]))
  assert.deepEqual(run.output.implementation, repair)
  assert.equal(run.output.failureReason, undefined)
})

test('even valid assistant JSON cannot submit an implementation', () => {
  const collector = new AgentOutputCollector({ browserSmoke: false })
  collector.append(
    Buffer.from(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify(result) }],
        },
      })
    )
  )
  const output = collector.finish()
  assert.equal(output.implementation, undefined)
  assert.match(output.failureReason ?? '', /submit_implementation/)
})

test('parent rejects unmatched, invalid and duplicate implementation submissions', () => {
  const call = { toolName: implementerToolName, toolCallId: '1' }
  const start = { ...call, type: 'tool_execution_start', args: result }
  const end = {
    ...call,
    type: 'tool_execution_end',
    isError: false,
    result: { details: { kind: 'implementation_submission' } },
  }
  function collect(...events: unknown[]) {
    const collector = new AgentOutputCollector({ browserSmoke: false })
    collector.append(
      Buffer.from(events.map((e) => JSON.stringify(e)).join('\n'))
    )
    return collector.finish()
  }
  assert.throws(() => collect(end), /matching call/)
  assert.throws(
    () => collect({ ...start, args: {} }, end),
    /Invalid implementation/
  )
  assert.throws(() => collect(start, end, start), /Duplicate/)
  assert.throws(
    () => collect(start, end, { ...start, toolCallId: '2' }, { ...end, toolCallId: '2' }),
    /Post-terminal/
  )
  assert.equal(
    collect(start, { ...end, isError: true }).implementation,
    undefined
  )
})

test('only eligible command IDs and nonempty probe evidence can be submitted', async t => {
  const reportableCommands = ['AC5:O1']
  const report = (obligationId: string, evidence: string) => ({
    ...result, suspectedFaultyProbe: { obligationId, evidence },
  })
  const valid = report('AC5:O1', 'A single escape matches all seven configuration fields.')
  const run = await runSubmissionTool(t,
    [[report('other', 'wrong command')], [report('AC5:O1', ' ')], [valid]],
    implementerToolName, pi => registerImplementerTools(pi, false, reportableCommands),
    new AgentOutputCollector({ browserSmoke: false, reportableCommands }))
  assert.equal(run.errors.length, 2)
  assert.equal(JSON.parse(JSON.parse(run.errors[0])[0].text).issues[0].template, 'AC5:O1')
  assert.deepEqual(run.output.implementation, valid)
})

test('unlimited implementation retries recognize nonconsecutive repeats without changing the budget', async t => {
  const bad = { ...result, checks: 3 }
  const run = await runSubmissionTool(t, [[bad], [{ ...result, checks: 4 }], [bad], [result]],
    implementerToolName, pi => registerImplementerTools(pi, false), new AgentOutputCollector({ browserSmoke: false }))
  const feedback = JSON.parse(JSON.parse(run.errors[2])[0].text)
  assert.equal(feedback.repeat.previousAttempt, 1)
  assert.equal(feedback.repeat.kind, 'identical_submission')
  assert.equal(feedback.remainingCorrections, null)
  assert.deepEqual(run.output.implementation, result)
})
