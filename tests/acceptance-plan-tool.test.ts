import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { compile } from '@earendil-works/pi-schema'
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Model,
  type Api,
} from '@earendil-works/pi-ai'
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent'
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

/** Real Pi lifecycle, deterministic model responses, no provider/network/schema enforcement. */
async function runPi(
  t: TestContext,
  script: Record<string, unknown>[][],
  maxSubmissions: number
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'acceptance-tool-sdk-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  })
  const runtime = await ModelRuntime.create({
    authPath: path.join(root, 'auth.json'),
    modelsPath: null,
    modelsStorePath: path.join(root, 'models'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
  t.mock.method(runtime, 'hasConfiguredAuth', () => true)
  const model = runtime.getModel('openai-codex', 'gpt-5.6-luna')
  assert.ok(model)
  const inputs: Context[] = []
  t.mock.method(
    runtime,
    'streamSimple',
    (
      _model: Model<Api>,
      input: Context,
      options: Parameters<ModelRuntime['streamSimple']>[2]
    ) => {
      const message: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        stopReason: 'toolUse',
        timestamp: Date.now(),
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }
      const result = createAssistantMessageEventStream()
      if (options?.signal?.aborted) {
        message.stopReason = 'aborted'
        message.errorMessage = 'Request aborted by the local submission tool.'
        result.push({ type: 'error', reason: 'aborted', error: message })
        result.end(message)
        return result
      }
      inputs.push(structuredClone(input))
      const args = script[inputs.length - 1]
      assert.ok(args, 'Unexpected additional model request')
      message.content = args.map((arguments_, index) => ({
        type: 'toolCall',
        id: `call-${inputs.length}-${index}`,
        name: 'submit_acceptance_plan',
        arguments: JSON.parse(JSON.stringify(arguments_)),
      }))
      result.push({ type: 'done', reason: 'toolUse', message })
      result.end(message)
      return result
    }
  )
  const resourceLoader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      (pi) =>
        registerAcceptancePlannerTools(pi, { ...context, maxSubmissions }),
    ],
  })
  await resourceLoader.reload()
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    model,
    modelRuntime: runtime,
    thinkingLevel: 'off',
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(root),
    tools: ['submit_acceptance_plan'],
  })
  t.after(() => session.dispose())
  const hookErrors: string[] = []
  await session.bindExtensions({
    abortHandler: () => {
      void session.abort()
    },
    onError: (error) => {
      hookErrors.push(error.error)
    },
  })
  const collector = new AgentOutputCollector({ ...context, maxSubmissions })
  const errors: string[] = []
  session.subscribe((event) => {
    collector.append(Buffer.from(JSON.stringify(event) + '\n'))
    if (event.type === 'tool_execution_end' && event.isError)
      errors.push(JSON.stringify(event.result.content))
  })
  await session.prompt('Submit an acceptance plan.')
  assert.deepEqual(hookErrors, [])
  return { output: collector.finish(), requests: inputs.length, errors, inputs }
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

test('zero repairs stops after a Pi pre-execution rejection', async (t) => {
  const result = await runPi(t, [[malformed()], [plan()]], 1)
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
})

test('acceptance stops later submissions in the same tool batch', async (t) => {
  const result = await runPi(t, [[plan(), plan()]], 3)
  assert.equal(result.requests, 1)
  assert.equal(result.output.acceptancePlan?.submissions.length, 1)
  assert.equal(result.output.acceptancePlan?.protocolError, undefined)
  assert.deepEqual(result.output.acceptancePlan?.plan, plan())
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
    ['obligations[1].command', 'missing_execution'],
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
  for (const issue of issues)
    assert.ok(feedback.includes(`${issue.path}: ${issue.message}`))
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
  const prose = new AgentOutputCollector(context)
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
