import { registerCheckTool, checkToolName } from '../pi/extensions/epic/verification-check-tool.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { compile } from '@earendil-works/pi-schema'
import { runSubmissionTool, type ScriptedTurn } from './submission-tool-fixture.ts'
import { registerAcceptancePlannerTools } from '../pi/extensions/epic/acceptance-planner-tools.ts'
import {
  AcceptancePlanSession,
  acceptancePlanResultKind,
  type AcceptancePlanContext,
} from '../pi/extensions/epic/acceptance-plan-session.ts'
import { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'
import {
  browserActionContracts,
  verificationPlanSchema,
  type VerificationPlan,
} from '../pi/extensions/epic/verification-contract.ts'
import {
  PlanValidationError,
  validateBrowserStep,
  validateVerificationPlan,
  validateSubmittedPlan,
} from '../pi/extensions/epic/verification-plan.ts'

const context: AcceptancePlanContext = {
  criteria: [{ id: 'task:AC1', text: 'The game is visible.' }],
  criterionVersion: 1,
  scenarioVersion: 1,
  maxSubmissions: 3,
}
function plan(): VerificationPlan {
  return {
    version: 1,
    criterionVersion: 1,
    criteria: context.criteria,
    obligations: [
      {
        id: 'task:O1',
        criterionId: 'task:AC1',
        expected: 'The game is visible.',
        method: 'agent_browser',
        steps: [{ action: 'capture', count: 1, intervalMs: 0 }],
      },
    ],
  }
}
function malformed(): Record<string, unknown> {
  return {
    ...plan(),
    obligations: [
      {
        ...plan().obligations[0],
        steps: [{ action: 'capture', value: 'scene-start' }],
      },
    ],
  }
}

function runPi(t: TestContext, script: ScriptedTurn[], maxSubmissions: number) {
  const planning = { ...context, maxSubmissions }
  return runSubmissionTool(t, script, 'submit_acceptance_plan',
    pi => {
      registerCheckTool(pi)
      registerAcceptancePlannerTools(pi, planning)
    }, new AgentOutputCollector({ acceptancePlan: planning }))
}

test('Pi schema rejections are corrected in the same session without constrained sampling', async (t) => {
  const result = await runPi(t, [[malformed()], [plan()]], 3)
  assert.equal(result.requests, 2)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /count/)
  assert.match(result.errors[0], /intervalMs/)
  assert.deepEqual(result.output.acceptancePlan?.plan, plan())
  assert.equal(result.output.acceptancePlan?.submissions.length, 2)
  assert.equal(result.output.acceptancePlan?.submissions[0].accepted, false)
  assert.equal(result.output.acceptancePlan?.submissions[1].accepted, true)
  const tool = result.inputs[0].messages
    .flatMap((message) =>
      message.role === 'system' ? (message.toolsAdded ?? []) : []
    )
    .find((item) => item.name === 'submit_acceptance_plan')
  assert.ok(tool)
  assert.equal(tool.constrainedSampling, false)
})

test('a planner reminder preserves the single submission allowance', async t => {
  const result = await runPi(t, [{ stopReason: 'stop', text: '' }, [plan()]], 1)
  assert.equal(result.requests, 2)
  assert.equal(result.reminders.length, 1)
  assert.match(result.reminders[0], /submit_acceptance_plan/)
  assert.equal(result.output.acceptancePlan?.submissions.length, 1)
  assert.deepEqual(result.output.acceptancePlan?.plan, plan())
})

test('a planner that ignores the reminder still reports an empty session for retry', async t => {
  const stop = { stopReason: 'stop', text: '' } as const
  const result = await runPi(t, [stop, stop], 1)
  assert.equal(result.requests, 2)
  assert.equal(result.reminders.length, 1)
  assert.equal(result.output.failureReason, undefined)
  assert.deepEqual(result.output.acceptancePlan?.submissions, [])
  assert.equal(result.output.acceptancePlan?.plan, undefined)
  assert.equal(result.output.acceptancePlan?.exhausted, false)
})

test('zero repairs stops after a Pi pre-execution rejection', async (t) => {
  const result = await runPi(t, [[malformed()], [plan()]], 1)
  assert.deepEqual(result.reminders, [])
  assert.equal(result.requests, 1, JSON.stringify(result.output.acceptancePlan))
  assert.equal(result.output.acceptancePlan?.exhausted, true)
  assert.equal(result.output.acceptancePlan?.plan, undefined)
  assert.equal(result.output.failureReason, undefined)
})

test('semantic rejections also receive feedback and exhaust the submission allowance', async (t) => {
  const bad = { ...plan(), version: 2 }
  const result = await runPi(t, [[bad], [bad], [bad], [plan()]], 3)
  assert.equal(result.requests, 3)
  assert.equal(result.output.acceptancePlan?.exhausted, true)
  assert.equal(result.output.acceptancePlan?.submissions.length, 3)
  assert.match(result.errors[0], /expected scenario version 1/)
  const [first, second, last] = result.errors.map(error => JSON.parse(JSON.parse(error)[0].text))
  assert.equal(first.repeat, undefined)
  assert.equal(first.issues[0].example, 1)
  assert.equal(second.repeat.kind, 'identical_submission')
  assert.equal(second.repeat.previousAttempt, 1)
  assert.deepEqual(second.repeat.paths, ['version'])
  assert.deepEqual(second.exampleSubmission, plan())
  assert.deepEqual(second.repeat, result.output.acceptancePlan?.submissions[1].repeat)
  assert.equal(last.repeat.previousAttempt, 2)
  assert.equal(last.remainingCorrections, 0)
  assert.equal(last.exampleSubmission, undefined)
  assert.equal(result.output.acceptancePlan?.plan, undefined)
})

test('acceptance stops later submissions in the same tool batch', async (t) => {
  const result = await runPi(t, [[plan(), plan()]], 3)
  assert.equal(result.requests, 1)
  assert.equal(result.output.acceptancePlan?.submissions.length, 1)
  assert.equal(result.output.acceptancePlan?.protocolError, undefined)
  assert.deepEqual(result.output.acceptancePlan?.plan, plan())

  const exhausted = await runPi(t, [[{ ...plan(), version: 2 }, plan()]], 1)
  assert.equal(exhausted.requests, 1)
  assert.equal(exhausted.output.acceptancePlan?.submissions.length, 1)
  assert.equal(exhausted.output.acceptancePlan?.protocolError, undefined)
  assert.equal(exhausted.output.acceptancePlan?.exhausted, true)
})

test('Pi coercion cannot silently normalize acceptance plans', async (t) => {
  const bad = { ...plan(), version: '1' }
  const result = await runPi(t, [[bad], [plan()]], 3)
  assert.equal(result.requests, 2)
  assert.equal(result.output.acceptancePlan?.submissions[0].accepted, false)
  assert.deepEqual(result.output.acceptancePlan?.plan, plan())
})

test('the next agent turn receives combined schema and semantic errors', async (t) => {
  const bad = {
    ...plan(),
    version: 2,
    criterionVersion: 2,
    criteria: [{ id: 'task:AC1', text: 'Changed criterion' }],
    obligations: [
      {
        ...plan().obligations[0],
        id: 'duplicate',
        criterionId: 'unknown',
        steps: [{ action: 'capture', intervalMs: 0 }],
      },
      {
        ...plan().obligations[0],
        id: 'duplicate',
        criterionId: 'unknown',
        method: 'static',
        steps: [{ action: 'capture', count: 2, intervalMs: 0 }],
      },
      {
        id: 'human',
        criterionId: 'unknown',
        expected: 'Appearance is acceptable.',
        method: 'human_only',
      },
    ],
  }
  const original = structuredClone(bad)
  const result = await runPi(t, [[bad], [plan()]], 3)
  assert.equal(result.requests, 2)
  assert.deepEqual(
    bad,
    original,
    'Validation must not normalize submitted data'
  )
  const issues = result.output.acceptancePlan?.submissions[0].issues
  assert.ok(issues)
  const expected = [
    ['obligations[0].steps[0].count', 'required'],
    ['criterionVersion', 'changed_criteria'],
    ['criteria', 'changed_criteria'],
    ['version', 'unexpected_version'],
    ['obligations[0].criterionId', 'unknown_criterion'],
    ['obligations[1].id', 'duplicate_id'],
    ['obligations[1].criterionId', 'unknown_criterion'],
    ['obligations[1].steps[0].intervalMs', 'invalid_interval'],
    ['obligations[1].steps', 'missing_assertion'],
    ['obligations[1].steps', 'unexpected_field'],
    ['obligations[1].execution', 'missing_execution'],
    ['obligations[2].criterionId', 'unknown_criterion'],
    ['obligations[2].reason', 'invalid_string'],
    ['obligations', 'omitted_criterion'],
  ]
  assert.deepEqual(
    issues.map(({ path, code }) => [path, code]),
    expected
  )
  const feedback = result.inputs[1].messages
    .filter((message) => message.role === 'toolResult')
    .flatMap((message) => message.content)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
  assert.deepEqual(JSON.parse(feedback), { issues, remainingCorrections: 2 })
  assert.deepEqual(result.output.acceptancePlan?.plan, plan())
})

test('malformed prerequisite fields suppress only dependent semantic checks', () => {
  for (const obligations of [
    null,
    'invalid',
    [null],
    [{ criterionId: 42 }],
    [{ ...plan().obligations[0], steps: [null, { action: 'unknown' }] }],
  ]) {
    const value = { ...plan(), version: 2, obligations }
    assert.throws(
      () => validateSubmittedPlan(value, context.criteria, 1, 1),
      (error) => {
        assert.ok(error instanceof PlanValidationError)
        assert.ok(
          error.issues.some((issue) => issue.code === 'unexpected_version')
        )
        assert.equal(
          error.issues.some((issue) => issue.code === 'omitted_criterion'),
          false
        )
        return true
      }
    )
  }
  for (const value of [
    null,
    [],
    'invalid',
    { obligations: [null], version: 'wrong' },
  ])
    assert.throws(
      () => validateSubmittedPlan(value, context.criteria, 1, 1),
      PlanValidationError
    )
  assert.throws(
    () =>
      validateBrowserStep(
        { action: 'capture', selector: 42, count: 2, intervalMs: 0 },
        'step'
      ),
    (error) => {
      assert.ok(error instanceof PlanValidationError)
      assert.deepEqual(
        error.issues.map((issue) => issue.path),
        ['step.selector', 'step.intervalMs']
      )
      return true
    }
  )
})

test('shared contract covers every action and preserves optional steps and extra properties', () => {
  const value = { ...plan(), extra: true }
  value.obligations[0].steps = Object.values(browserActionContracts).map(
    (entry) => structuredClone(entry.example)
  ) as VerificationPlan['obligations'][number]['steps']
  assert.ok(compile(verificationPlanSchema).check(value))
  assert.equal(validateVerificationPlan(value, context.criteria, 1), value)
  delete value.obligations[0].steps
  validateVerificationPlan(value, context.criteria, 1)
  for (const step of [
    { action: 'capture', count: 2, intervalMs: 0 },
    { action: 'hold', keys: ['Space', 'Space'], durationMs: 1 },
    { action: 'resize', width: 0, height: 600 },
    { action: 'wait', durationMs: Number.MAX_SAFE_INTEGER + 1 },
    { action: 'pointer', x: Infinity, y: 0 },
  ])
    assert.throws(() => validateBrowserStep(step, 'step'), PlanValidationError)
})

test('submission collector requires correlated successful tool results and rejects duplicates', () => {
  const session = new AcceptancePlanSession(context)
  session.observe({
    type: 'tool_execution_end',
    toolName: 'submit_acceptance_plan',
    toolCallId: 'missing',
    isError: false,
    result: { details: { kind: acceptancePlanResultKind, plan: plan() } },
  })
  assert.match(session.finish().protocolError ?? '', /matching call/)
  const duplicate = new AcceptancePlanSession(context)
  const start = {
    type: 'tool_execution_start',
    toolName: 'submit_acceptance_plan',
    toolCallId: 'call',
    args: plan(),
  }
  duplicate.observe(start)
  duplicate.observe(start)
  assert.match(duplicate.finish().protocolError ?? '', /ended before|Duplicate/)
  const incomplete = new AcceptancePlanSession(context)
  incomplete.observe(start)
  assert.match(incomplete.finish().protocolError ?? '', /ended before/)
  const prose = new AgentOutputCollector({ acceptancePlan: context })
  prose.append(
    Buffer.from(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify(plan()) }],
        },
      }) + '\n'
    )
  )
  assert.equal(prose.finish().acceptancePlan?.plan, undefined)
  const changed = new AcceptancePlanSession(context)
  changed.observe(start)
  const other = plan()
  other.obligations[0].expected = 'Changed expectation'
  changed.observe({
    type: 'tool_execution_end',
    toolName: 'submit_acceptance_plan',
    toolCallId: 'call',
    isError: false,
    result: { details: { kind: acceptancePlanResultKind, plan: other } },
  })
  assert.match(
    changed.finish().protocolError ?? '',
    /changed the submitted plan/
  )
})

test('semantic validation preserves frozen criteria, coverage and execution requirements', () => {
  for (const value of [
    { ...plan(), criteria: [{ id: 'task:AC1', text: 'Weakened criterion' }] },
    { ...plan(), criterionVersion: 2 },
    { ...plan(), obligations: [] },
    { ...plan(), obligations: [plan().obligations[0], plan().obligations[0]] },
    {
      ...plan(),
      obligations: [{ ...plan().obligations[0], criterionId: 'unknown' }],
    },
    {
      ...plan(),
      obligations: [{ ...plan().obligations[0], method: 'static' }],
    },
    {
      ...plan(),
      obligations: [{ ...plan().obligations[0], method: 'human_only' }],
    },
    {
      ...plan(),
      obligations: [{ ...plan().obligations[0], method: 'automated' }],
    },
  ])
    assert.throws(
      () => validateVerificationPlan(value, context.criteria, 1),
      PlanValidationError
    )
})

function withCommand(command: string) {
  return {
    ...plan(),
    obligations: [
      {
        id: 'task:O1',
        criterionId: 'task:AC1',
        expected: 'The game is visible.',
        method: 'static',
        execution: { kind: 'shell', commandProtocol: 'verdict-v1', command },
      },
    ],
  }
}

test('Node bodies compile without invocation in the tool and collector', async (t) => {
  const node = (source: string) => ({
    ...plan(),
    obligations: [
      {
        id: 'task:O1',
        criterionId: 'task:AC1',
        expected: 'Mount exists',
        method: 'static',
        execution: { kind: 'node', source },
      },
    ],
  })
  const valid = node('await Promise.resolve()\nthrow Error("never run")')
  const result = await runPi(t, [[node('return /[/')], [valid]], 2)
  assert.equal(
    result.output.acceptancePlan?.submissions[0].issues[0].path,
    'obligations[0].execution.source'
  )
  assert.deepEqual(result.output.acceptancePlan?.plan, valid)
})

test('shell syntax errors reach the planner and parent before review', async t => {
  const invalid = withCommand(`node -e 'const mount = /id=["'"']game-container["'"']/.test(h);'`)
  const valid = withCommand(`node -e 'throw Error("must never execute")'`)
  const result = await runPi(t, [[invalid], [valid]], 2)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /invalid_shell_syntax/)
  assert.ok(result.output.acceptancePlan)
  const [issue] = result.output.acceptancePlan.submissions[0].issues
  assert.equal(issue.path, 'obligations[0].execution.command')
  assert.equal(issue.code, 'invalid_shell_syntax')
  assert.deepEqual(result.output.acceptancePlan?.plan, valid)
})

test('plan submission rejects malformed regex literals without executing JavaScript', async t => {
  const valid = withCommand(`node -e 'throw Error("must never execute"); /visible/.test("visible")'`)
  const result = await runPi(t, [
    [withCommand('node -e "const bad = /[/"')],
    [withCommand("node --eval 'const bad = /(/'")],
    [valid],
  ], 3)
  assert.equal(result.errors.length, 2)
  assert.match(JSON.stringify(result.errors), /Invalid regular expression/)
  assert.deepEqual(result.output.acceptancePlan?.plan, valid)
})

test('planner corrects Playwright syntax before running any code', async t => {
  const withCode = (code: string) => ({
    ...plan(),
    obligations: [{ ...plan().obligations[0], steps: [{ action: 'playwright', code }] }],
  })
  const invalid = withCode('await page.title(')
  const valid = withCode('throw Error("must never execute"); return await page.title()')
  const result = await runPi(t, [[invalid], [valid]], 2)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /obligations\[0\]\.steps\[0\]\.code/)
  assert.deepEqual(result.output.acceptancePlan?.plan, valid)
})

test('free checks and counted submissions report matching syntax issues once', async t => {
  const checks = [
    { id: 'read', execution: { kind: 'node', source: 'return (' } },
    { id: 'list', execution: { kind: 'shell', commandProtocol: 'verdict-v1', command: 'if true' } },
  ]
  const invalid = {
    ...plan(),
    obligations: checks.map(check => ({
      ...check, method: 'static', criterionId: 'task:AC1', expected: 'Visible',
    })),
  }
  const result = await runPi(t, [
    { tool: checkToolName, args: { checks } }, [invalid], [plan()],
  ], 2)
  const responses = result.inputs[2].messages
    .filter(message => message.role === 'toolResult')
    .flatMap(message => message.content)
    .filter(part => part.type === 'text')
    .map(part => JSON.parse(part.text))
  const attempts = result.output.acceptancePlan?.submissions
  assert.ok(attempts)
  assert.deepEqual(attempts.map(a => a.accepted), [false, true])
  const issues = attempts[0].issues
  assert.deepEqual(responses[1], { issues, remainingCorrections: 1 })
  assert.deepEqual(issues.map(i => i.code), ['invalid_javascript', 'invalid_shell_syntax'])
  assert.deepEqual(responses[0], {
    valid: false,
    results: checks.map(({ id }, index) => {
      const field = index === 0 ? 'source' : 'command'
      const issue = issues[index]
      assert.equal(issue.path, `obligations[${index}].execution.${field}`)
      assert.ok(issue.message.startsWith(`Check ${id}: `))
      return { id, valid: false, issues: [{
        path: `checks[${index}].execution.${field}`,
        code: issue.code, message: issue.message.slice(`Check ${id}: `.length),
        expected: issue.expected, received: issue.received, correction: issue.correction,
      }] }
    }),
  })
})

test('structured browser specifications have identical tool and collector diagnostics', async (t) => {
  const valid = plan()
  const check = valid.obligations[0]
  delete check.steps
  check.specification = {
    target: 'Main panel',
    setup: 'Wait for readiness',
    cases: [
      { id: 'desktop', input: 'Resize to desktop' },
      { id: 'mobile', input: 'Resize to mobile' },
    ],
    procedure: ['Measure rendered bounds'],
    evidence: ['offset'],
  }
  const bad = structuredClone(valid)
  const spec = bad.obligations[0].specification
  assert.ok(spec)
  spec.cases[1].id = 'desktop'
  spec.target = ' '
  spec.procedure = []
  spec.evidence = []
  bad.obligations[0].steps = [{ action: 'observe', expression: 'innerWidth' }]
  const result = await runPi(t, [[bad], [valid]], 2)
  const issues = result.output.acceptancePlan?.submissions[0].issues
  assert.ok(issues)
  assert.deepEqual(
    new Set(issues.map((issue) => issue.path)),
    new Set(
      [
        'specification.cases[1].id',
        'specification.target',
        'specification.procedure',
        'specification.evidence',
        'steps',
      ].map((path) => 'obligations[0].' + path)
    )
  )
  const feedback = result.inputs[1].messages
    .filter((m) => m.role === 'toolResult')
    .flatMap((m) => m.content)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
  assert.deepEqual(JSON.parse(feedback).issues, issues)
  assert.deepEqual(result.output.acceptancePlan?.plan, valid)
  spec.cases = []
  assert.throws(
    () => validateSubmittedPlan(bad, context.criteria, 1, 1),
    /specification.cases/
  )
})
