import {
  registerCheckTool,
  checkToolName,
} from '../pi/extensions/epic/verification-check-tool.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { compile } from '@earendil-works/pi-schema'
import {
  runSubmissionTool,
  type ScriptedTurn,
} from './submission-tool-fixture.ts'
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
        id: 'task:AC1:O1',
        criterionId: 'task:AC1',
        expected: 'The game is visible.',
        method: 'agent_browser',
        steps: [{ action: 'capture', count: 1, intervalMs: 0 }],
      },
    ],
  }
}
const browser = {
  criterionId: 'task:AC1',
  method: 'agent_browser',
  expected: 'Visible',
  target: 'Main panel',
  setup: 'Wait for readiness',
  cases: ['Desktop', 'Mobile'],
  procedure: ['Measure bounds'],
  evidence: ['bounds'],
}
const addBrowser = { tool: 'add_obligation', args: browser }
const submit = [{}]

function runPi(
  t: TestContext,
  script: ScriptedTurn[],
  maxSubmissions: number,
  criteria = context.criteria
) {
  const planning = { ...context, criteria, maxSubmissions }
  return runSubmissionTool(
    t,
    script,
    'submit_acceptance_plan',
    (pi) => {
      registerCheckTool(pi)
      registerAcceptancePlannerTools(pi, planning)
    },
    new AgentOutputCollector({ acceptancePlan: planning })
  )
}

test('Pi edits are atomic, assign IDs and do not spend final submissions', async (t) => {
  const result = await runPi(
    t,
    [
      { tool: 'add_obligation', args: { ...browser, id: 'invented' } },
      {
        tool: 'add_obligation',
        args: { ...browser, pathHints: ['src/main.js'] },
      },
      addBrowser,
      { tool: 'set_file_hints', args: { new: ['src/main.js'] } },
      {
        tool: 'add_obligation',
        args: {
          criterionId: 'task:AC1',
          expected: 'Trace',
          method: 'source_review',
          question: 'Where is the panel mounted?',
        },
      },
      {
        tool: 'replace_obligation',
        args: {
          id: 'task:AC1:O2',
          method: 'source_review',
          expected: 'Broken',
        },
      },
      {
        tool: 'replace_obligation',
        args: {
          id: 'task:AC1:O1',
          method: 'agent_browser',
          target: browser.target,
          setup: browser.setup,
          expected: 'Corrected',
          cases: ['Mobile', 'Wide'],
          procedure: browser.procedure,
          evidence: browser.evidence,
        },
      },
      submit,
    ],
    1
  )
  assert.equal(result.errors.length, 3, JSON.stringify(result.errors))
  const output = result.output.acceptancePlan
  assert.equal(output?.protocolError, undefined)
  assert.equal(output?.submissions.length, 1)
  const value = output?.plan
  assert.ok(value)
  assert.deepEqual(value.fileHints, { new: ['src/main.js'] })
  assert.deepEqual(value.criteria, context.criteria)
  assert.deepEqual(
    value.obligations.map((o) => o.id),
    ['task:AC1:O1', 'task:AC1:O2']
  )
  assert.deepEqual(value.obligations[0].specification?.cases, [
    { id: 'case-2', input: 'Mobile' },
    { id: 'case-3', input: 'Wide' },
  ])
  assert.equal(value.obligations[1].expected, 'Trace')
})

test('only final coverage errors spend submissions and failed edits preserve the draft', async (t) => {
  const result = await runPi(
    t,
    [
      addBrowser,
      { tool: 'remove_obligation', args: { id: 'task:AC1:O1' } },
      submit,
      addBrowser,
      submit,
    ],
    2
  )
  const output = result.output.acceptancePlan
  assert.deepEqual(
    output?.submissions.map((s) => s.accepted),
    [false, true]
  )
  assert.equal(output?.submissions[0].issues[0].code, 'omitted_criterion')
  assert.equal(output?.plan?.obligations[0].id, 'task:AC1:O2')
})

const twoCriteria = [
  ...context.criteria,
  { id: 'task:AC2', text: 'Second check' },
]

test('Pi and parent compare rejected drafts even though final arguments are empty', async (t) => {
  const result = await runPi(
    t,
    [submit, addBrowser, submit, submit],
    3,
    twoCriteria
  )
  const attempts = result.output.acceptancePlan?.submissions
  assert.ok(attempts)
  assert.equal(attempts[1].repeat, undefined)
  assert.equal(attempts[1].issues[0].received, 'array of length 1')
  assert.doesNotMatch(result.errors[1], /identical_submission|unchanged_fields/)
  assert.match(result.errors[1], /array of length 1/)
  assert.equal(attempts[2].repeat?.kind, 'identical_submission')
  assert.equal(attempts[2].repeat?.previousAttempt, 2)
  assert.match(result.errors[2], /identical_submission/)
})

test('recovery describes edits after rejection without spending another attempt', async (t) => {
  const stop = { stopReason: 'stop', text: '' } as const
  const turns = [submit, addBrowser, stop, stop]
  const partial = await runPi(t, turns, 2, twoCriteria)
  const output = partial.output.acceptancePlan
  assert.ok(output?.lastRejection)
  assert.equal(output.submissions.length, 1)
  assert.equal(output.submissions[0].issues.length, 2)
  assert.equal(output.lastRejection.issues.length, 1)
  assert.match(output.lastRejection.issues[0].message, /task:AC2/)
  assert.deepEqual(output.lastRejection.args, output.draft)

  const complete = await runPi(t, turns, 2)
  const recovered = complete.output.acceptancePlan
  assert.ok(recovered?.lastRejection)
  assert.equal(recovered.lastRejection.issues[0].code, 'missing_submission')
  assert.equal(recovered.submissions[0].issues[0].code, 'omitted_criterion')
  assert.equal(recovered.plan, undefined)
})

test('parent rejects mismatched edits and incomplete calls', () => {
  const start = {
    type: 'tool_execution_start',
    toolName: 'add_obligation',
    toolCallId: 'edit',
    args: browser,
  }
  const bad = new AcceptancePlanSession(context)
  bad.observe(start)
  bad.observe({
    ...start,
    type: 'tool_execution_end',
    isError: false,
    result: { details: { tool: 'add_obligation', id: 'forged' } },
  })
  assert.match(bad.finish().protocolError ?? '', /draft acknowledgement/)
  assert.deepEqual(bad.snapshot().draft?.obligations, [])
  const unfinished = new AcceptancePlanSession(context)
  unfinished.observe(start)
  assert.match(
    unfinished.finish().protocolError ?? '',
    /before its tool result/
  )
})

test('a new planner session can replace one reviewed check without resubmitting its siblings', async (t) => {
  const seed = plan()
  seed.obligations.push({
    id: 'task:AC1:O2',
    method: 'source_review',
    criterionId: 'task:AC1',
    question: 'Trace the mount',
    expected: 'Mounted',
  })
  const planning = { ...context, draft: seed }
  const result = await runSubmissionTool(
    t,
    [
      {
        tool: 'replace_obligation',
        args: {
          id: 'task:AC1:O2',
          method: 'source_review',
          expected: 'Mounted',
          question: 'Trace the mount through helpers',
        },
      },
      submit,
    ],
    'submit_acceptance_plan',
    (pi) => registerAcceptancePlannerTools(pi, planning),
    new AgentOutputCollector({ acceptancePlan: planning })
  )
  const value = result.output.acceptancePlan?.plan
  assert.ok(value)
  assert.deepEqual(value.obligations[0], seed.obligations[0])
  assert.deepEqual(value.obligations[1], {
    ...seed.obligations[1],
    question: 'Trace the mount through helpers',
  })
  assert.equal(seed.obligations[1].question, 'Trace the mount')
})

test('a planner reminder preserves the single submission allowance', async (t) => {
  const result = await runPi(
    t,
    [addBrowser, { stopReason: 'stop', text: '' }, submit],
    1
  )
  assert.equal(result.requests, 3)
  assert.equal(result.reminders.length, 1)
  assert.match(result.reminders[0], /submit_acceptance_plan/)
  assert.equal(result.output.acceptancePlan?.submissions.length, 1)
  assert.equal(
    result.output.acceptancePlan?.plan?.obligations[0].expected,
    'Visible'
  )
})

test('a planner that ignores the reminder still reports an empty session for retry', async (t) => {
  const stop = { stopReason: 'stop', text: '' } as const
  const result = await runPi(t, [stop, stop], 1)
  assert.equal(result.requests, 2)
  assert.equal(result.reminders.length, 1)
  assert.equal(result.output.failureReason, undefined)
  assert.deepEqual(result.output.acceptancePlan?.submissions, [])
  assert.equal(result.output.acceptancePlan?.plan, undefined)
  assert.equal(result.output.acceptancePlan?.exhausted, false)
})

test('final arguments cannot overwrite the draft, and exhaustion cancels queued calls', async (t) => {
  const result = await runPi(
    t,
    [addBrowser, [plan()], [plan()], [plan(), {}]],
    3
  )
  const output = result.output.acceptancePlan
  assert.equal(output?.exhausted, true)
  assert.equal(output.protocolError, undefined)
  assert.equal(output.submissions.length, 3)
  assert.equal(output.submissions[1].repeat?.kind, 'identical_submission')
  assert.deepEqual(output.lastRejection?.args, output.draft)
  assert.equal(output.draft?.obligations[0].expected, 'Visible')
  const accepted = await runPi(t, [addBrowser, [{}, {}]], 1)
  assert.equal(accepted.output.acceptancePlan?.submissions.length, 1)
  assert.equal(accepted.output.acceptancePlan?.protocolError, undefined)
})

test('combined schema and semantic errors retain field paths', () => {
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
  let issues
  try {
    validateSubmittedPlan(bad, context.criteria, 1, 1)
  } catch (error) {
    assert.ok(error instanceof PlanValidationError)
    issues = error.issues
  }
  assert.deepEqual(bad, original)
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
    args: {},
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
  const changed = new AcceptancePlanSession({ ...context, draft: plan() })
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

test('invalid executable edits are rejected before execution and can be fixed for free', async (t) => {
  const command = (command: string) => ({
    tool: 'add_obligation',
    args: {
      criterionId: 'task:AC1',
      expected: 'Visible',
      method: 'static',
      execution: { kind: 'shell', commandProtocol: 'verdict-v1', command },
    },
  })
  const node = (source: string) => ({
    tool: 'add_obligation',
    args: {
      criterionId: 'task:AC1',
      expected: 'Visible',
      method: 'static',
      execution: { kind: 'node', source },
    },
  })
  const playwright = (code: string) => ({
    tool: 'add_obligation',
    args: {
      criterionId: 'task:AC1',
      expected: 'Visible',
      method: 'automated',
      steps: [
        { action: 'playwright', code },
        { action: 'visible', selector: '#root', value: '' },
      ],
    },
  })
  const result = await runPi(
    t,
    [
      {
        tool: checkToolName,
        args: {
          checks: [{ id: 'read', execution: node('return (').args.execution }],
        },
      },
      node('return ('),
      command('if true'),
      command('node -e "const bad = /[/"'),
      command("node --eval 'const bad = /(/'"),
      playwright('await page.title('),
      playwright('throw Error("must never execute")'),
      node('await Promise.resolve(); throw Error("never run")'),
      command('echo ok'),
      submit,
    ],
    1
  )
  assert.equal(result.errors.length, 5, JSON.stringify(result.errors))
  assert.match(result.errors[0], /execution.source/)
  assert.match(result.errors[1], /execution.command/)
  assert.match(result.errors[2], /Invalid regular expression/)
  assert.match(result.errors[3], /Invalid regular expression/)
  assert.match(result.errors[4], /steps.*code/)
  assert.equal(result.output.acceptancePlan?.plan?.obligations.length, 3)
  assert.equal(result.output.acceptancePlan?.submissions.length, 1)
})

test('browser specifications cannot mix with typed containment or coerce dimensions', async (t) => {
  const bounds = {
    viewports: [{ width: 1280, height: 720 }],
    readiness: 'ready',
    stabilization: 'stable',
    observationMs: 250,
    tolerancePx: 2,
    temporaryOverflow: 'forbidden',
  }
  const containment = {
    criterionId: browser.criterionId,
    method: 'agent_browser',
    expected: 'Contained',
    viewportBounds: bounds,
  }
  const result = await runPi(
    t,
    [
      { tool: 'add_obligation', args: { ...browser, viewportBounds: bounds } },
      {
        tool: 'add_obligation',
        args: {
          ...containment,
          viewportBounds: { ...bounds, tolerancePx: '2' },
        },
      },
      { tool: 'add_obligation', args: containment },
      submit,
    ],
    1
  )
  assert.equal(result.errors.length, 2)
  assert.deepEqual(result.output.acceptancePlan?.plan?.obligations, [
    { ...containment, id: 'task:AC1:O1' },
  ])
})

test('structured browser specifications report exact paths', () => {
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
  let issues
  try {
    validateSubmittedPlan(bad, context.criteria, 1, 1)
  } catch (error) {
    assert.ok(error instanceof PlanValidationError)
    issues = error.issues
  }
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
  spec.cases = []
  assert.throws(
    () => validateSubmittedPlan(bad, context.criteria, 1, 1),
    /specification.cases/
  )
})
