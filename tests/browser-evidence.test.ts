import { caseReportLines } from '../pi/extensions/epic/browser-case-report.ts'
import { BrowserValidationError } from '../pi/extensions/epic/browser-validation.ts'
import { collectMeasurements, validateMeasurement } from '../pi/extensions/epic/browser-measurements.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { concludeBrowserProbe } from '../pi/extensions/epic/browser-conclusion.ts'
import { validateCaptureBudget } from '../pi/extensions/epic/browser-capture.ts'
import { validateBrowserStep } from '../pi/extensions/epic/verification-plan.ts'
import { validateAcceptanceEvidence } from '../pi/extensions/epic/acceptance-validation.ts'
import type {
  BrowserCaseResult,
  BrowserConclusion,
  BrowserProbe,
} from '../pi/extensions/epic/browser-evidence-types.ts'
import type { VerificationCycle, VerificationObligation } from '../pi/extensions/epic/verification-types.ts'
import verifierTools from '../pi/extensions/epic/verifier-tools.ts'
import type {
  ExtensionAPI,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-evidence-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const obligation: VerificationObligation = {
    id: 'movement',
    criterionId: 'AC1',
    expected: 'Right moves the paddle',
    method: 'agent_browser',
  }
  const probe: BrowserProbe = {
    id: 'probe',
    obligationId: obligation.id,
    criterionId: obligation.criterionId,
    identity: 'cycle',
    attempt: 1,
    invocationId: 'invocation',
    startedAt: 10,
    completedAt: 30,
    steps: [
      { action: 'observe', expression: 'window.paddle.x' },
      { action: 'observe', expression: 'window.paddle.x' },
    ],
    observations: [
      {
        id: 'before',
        stepIndex: 0,
        timestamp: 10,
        kind: 'observation',
        value: 40,
      },
      {
        id: 'after',
        stepIndex: 1,
        timestamp: 30,
        kind: 'observation',
        value: 80,
      },
    ],
    images: [],
    runtimeErrors: [],
    probeErrors: [],
    artifact: path.join(root, 'probe.json'),
    trace: '',
  }
  await fs.writeFile(probe.artifact, JSON.stringify(probe))
  const conclusion: BrowserConclusion = {
    obligationId: obligation.id,
    outcome: 'pass',
    basis: 'motion',
    evidenceIds: ['before', 'after'],
    explanation: 'After Right, paddle x increased from 40 to 80.',
    observations: [
      { target: 'paddle', targetIdentity: 'window.paddle', evidenceId: 'before', property: 'x', value: '40 CSS pixels' },
      { target: 'paddle', targetIdentity: 'window.paddle', evidenceId: 'after', property: 'x', value: '80 CSS pixels' },
    ],
    selfCheck: {
      alternativeExplanation: 'Another object could move while the paddle stays still.',
      counterEvidence: 'Both reads select window.paddle.x, not another object.',
      wouldPassIfBroken: false,
      reasoning: 'The same paddle property increased after Right; a stationary paddle would not satisfy this comparison.',
    },
    temporalComparison: 'The same page was measured before and after Right.',
    limitations: [],
  }
  const options = {
    obligation,
    probes: [probe],
    invocationId: 'invocation',
    identity: 'cycle',
    attempt: 1,
    artifactRoot: root,
    nowMs: () => 40,
  }
  return {
    root,
    probe,
    conclusion,
    options,
    conclude: (c: BrowserConclusion) =>
      concludeBrowserProbe({ ...options, conclusion: c }),
  }
}

test('conclusions preserve runtime evidence and reject altered persisted interpretations', async (t) => {
  const f = await fixture(t)
  const result = await f.conclude(f.conclusion)
  const plan = {
    version: 1,
    criterionVersion: 1,
    criteria: [{ id: 'AC1', text: f.options.obligation.expected }],
    obligations: [f.options.obligation],
  }
  assert.equal(
    (await validateAcceptanceEvidence([result], plan, 'cycle', 1, f.root))
      .problems.length,
    0
  )
  assert.ok(result.conclusion)
  const altered = {
    ...result,
    conclusion: {
      ...result.conclusion,
      explanation: 'Unsupported changed claim',
    },
  }
  assert.match(
    (
      await validateAcceptanceEvidence([altered], plan, 'cycle', 1, f.root)
    ).problems.join(' '),
    /Conclusion differs/
  )
  assert.match(
    (
      await validateAcceptanceEvidence(
        [{ ...result, conclusion: undefined }],
        plan,
        'cycle',
        1,
        f.root
      )
    ).problems.join(' '),
    /explicit recorded conclusion/
  )
})

test('structured observations and a discriminating self-check are required before passing', async t => {
  const f = await fixture(t)
  for (const missing of ['observations', 'selfCheck'] as const) {
    const legacy = { ...f.conclusion, [missing]: undefined } as unknown as BrowserConclusion
    await assert.rejects(f.conclude(legacy), /Incompatible browser conclusion/)
  }
  await assert.rejects(f.conclude({ ...f.conclusion, observations: [] }), /structured observations.*Missing evidence IDs: before, after\./)
  for (const field of ['target', 'targetIdentity', 'evidenceId', 'property', 'value'] as const)
    await assert.rejects(f.conclude({
      ...f.conclusion,
      observations: [{ ...f.conclusion.observations[0], [field]: ' ' }],
    }), /Structured observations require/)
  for (const field of ['alternativeExplanation', 'counterEvidence', 'reasoning'] as const)
    await assert.rejects(f.conclude({
      ...f.conclusion, selfCheck: { ...f.conclusion.selfCheck, [field]: ' ' },
    }), /Self-check requires/)
  await assert.rejects(f.conclude({
    ...f.conclusion, selfCheck: { ...f.conclusion.selfCheck, wouldPassIfBroken: true },
  }), /cannot establish a pass/)
  await assert.rejects(f.conclude({
    ...f.conclusion,
    observations: [{ ...f.conclusion.observations[0], evidenceId: 'uncited-image' }],
  }), /must reference cited evidence/)
  await assert.rejects(f.conclude({ ...f.conclusion, observations: f.conclusion.observations.slice(0, 1) }), /Missing evidence IDs: after\./)
  const result = await f.conclude(f.conclusion)
  assert.deepEqual(result.conclusion?.observations, f.conclusion.observations)
  assert.deepEqual(result.conclusion?.selfCheck, f.conclusion.selfCheck)
})

test('motion cannot compare different target identities or unrelated properties', async t => {
  const f = await fixture(t)
  for (const change of [
    { target: 'ball', targetIdentity: 'white circle' },
    { targetIdentity: 'another paddle' },
    { property: 'y' },
  ]) {
    await assert.rejects(f.conclude({
      ...f.conclusion,
      observations: [f.conclusion.observations[0], { ...f.conclusion.observations[1], ...change }],
    }), /same target identity and property/)
  }
})

test('foreign/stale IDs and motion from separate executions cannot establish acceptance', async (t) => {
  const f = await fixture(t)
  for (const evidenceIds of [['unknown'], ['probe']]) {
    await assert.rejects(
      f.conclude({ ...f.conclusion, evidenceIds }),
      /unknown|timed|measured/
    )
  }
  for (const [field, value] of [
    ['invocationId', 'old'],
    ['identity', 'old'],
    ['attempt', 2],
    ['obligationId', 'other'],
  ] as const) {
    const other = { ...f.probe, [field]: value }
    await assert.rejects(
      concludeBrowserProbe({
        ...f.options,
        probes: [other],
        conclusion: f.conclusion,
      }),
      /foreign or stale.*No current evidence.*browser_verify/
    )
  }
  const second = {
    ...f.probe,
    id: 'second',
    observations: [{ ...f.probe.observations[1], id: 'other-after' }],
  }
  await assert.rejects(
    concludeBrowserProbe({
      ...f.options,
      probes: [f.probe, second],
      conclusion: { ...f.conclusion, evidenceIds: ['before', 'other-after'] },
    }),
    /separateExecutions/
  )
  await assert.rejects(
    concludeBrowserProbe({
      ...f.options,
      probes: [f.probe, second],
      conclusion: {
        ...f.conclusion,
        evidenceIds: ['before', 'other-after'],
        separateExecutions: 'Independent fresh pages.',
      },
    }),
    /same probe/
  )
  await assert.rejects(
    f.conclude({ ...f.conclusion, basis: 'visual' }),
    /image IDs/
  )
})

test('probe success, fixtures, visibility and unconditional assertions alone never pass', async (t) => {
  const f = await fixture(t)
  for (const step of [
    { action: 'inspect' as const, expression: 'true' },
    { action: 'visible' as const, selector: 'canvas', value: 'true' },
    { action: 'fixture' as const, expression: 'true' },
  ]) {
    f.probe.steps = [step]
    f.probe.observations = [
      {
        id: 'trivial',
        stepIndex: 0,
        timestamp: 10,
        kind: step.action === 'fixture' ? 'fixture' : 'assertion',
        value: true,
        passed: true,
      },
    ]
    await assert.rejects(
      f.conclude({
        ...f.conclusion,
        basis: 'observations',
        evidenceIds: ['trivial'],
      }),
      /measured/
    )
  }
})

test('runtime errors survive corrected probes while probe failures can be corrected', async (t) => {
  const f = await fixture(t)
  const previous = {
    ...f.probe,
    invocationId: 'previous',
    runtimeErrors: ['Uncaught game exception'],
  }
  await assert.rejects(
    concludeBrowserProbe({
      ...f.options,
      probes: [previous, f.probe],
      conclusion: f.conclusion,
    }),
    /runtime errors/
  )
  await assert.rejects(
    concludeBrowserProbe({
      ...f.options,
      probes: [{ ...f.probe, probeErrors: ['Wrong selector'] }],
      conclusion: f.conclusion,
    }),
    /probe has errors/
  )
  assert.equal(
    (
      await concludeBrowserProbe({
        ...f.options,
        probes: [
          { ...previous, runtimeErrors: [], probeErrors: ['Wrong selector'] },
          f.probe,
        ],
        conclusion: f.conclusion,
      })
    ).outcome,
    'pass'
  )
  const unresolved = await f.conclude({
    ...f.conclusion,
    outcome: 'inconclusive',
    evidenceIds: [],
    observations: [],
    gap: 'inconclusive',
    limitations: ['Trajectory not measurable.'],
  })
  assert.equal(unresolved.gap, 'inconclusive')
  await assert.rejects(
    f.conclude({ ...f.conclusion, outcome: 'inconclusive' }),
    /gap/
  )
})

test('capture counts, intervals and held-key/wait steps are validated', () => {
  const limits = { actionTimeoutMs: 15_000, maxFrames: 12, maxCaptureDurationMs: 10_000 }
  for (const step of [
    { action: 'capture', count: 0, intervalMs: 0 },
    { action: 'capture', count: 2, intervalMs: 0 },
    { action: 'wait', durationMs: -1 },
    { action: 'key_down', key: '' },
    { action: 'mouse_down' },
    { action: 'mouse_up', button: 'primary' },
    { action: 'click_at', x: 10, y: 20 },
    { action: 'click_at', x: NaN, y: 20, button: 'left' },
    { action: 'click_at', x: 10, y: Infinity, button: 'right' },
    { action: 'hold', keys: [], durationMs: 10 },
    { action: 'hold', keys: ['ArrowRight', 'ArrowRight'], durationMs: 10 },
    { action: 'hold', keys: [' '], durationMs: 10 },
    { action: 'hold', keys: [42], durationMs: 10 },
    { action: 'hold', keys: 'ArrowRight', durationMs: 10 },
    { action: 'hold', keys: ['ArrowRight'], durationMs: -1 },
    { action: 'hold', keys: ['ArrowRight'], durationMs: 1.5 },
    { action: 'hold', keys: ['ArrowRight'], durationMs: Infinity },
    { action: 'resize', width: 0, height: 600 },
    { action: 'resize', width: 800, height: 1.5 },
    { action: 'resize', width: 800, height: Infinity },
    { action: 'playwright', code: ' ' },
  ])
    assert.throws(() => validateBrowserStep(step, 'step'))
  validateBrowserStep({ action: 'resize', width: 900, height: 900 }, 'step')
  for (const button of ['left', 'middle', 'right']) {
    validateBrowserStep({ action: 'mouse_down', button }, 'step')
    validateBrowserStep({ action: 'mouse_up', button }, 'step')
    validateBrowserStep({ action: 'click_at', x: 10.5, y: 20, button }, 'step')
  }
  validateBrowserStep({ action: 'hold', keys: ['ArrowRight', 'Space'], durationMs: 0 }, 'step')
  validateBrowserStep({ action: 'playwright', code: 'return await page.title();' }, 'step')
  assert.throws(
    () => validateBrowserStep({ action: 'playwright', code: 'return (' }, 'steps[2]'),
    /steps\[2\]\.code:/
  )
  assert.throws(
    () =>
      validateCaptureBudget(
        [{ action: 'capture', count: 13, intervalMs: 1 }],
        limits
      ),
    /budget/
  )
  assert.throws(
    () =>
      validateCaptureBudget(
        [{ action: 'capture', count: 3, intervalMs: 6000 }],
        limits
      ),
    /budget/
  )
  assert.throws(
    () =>
      validateCaptureBudget([{ action: 'wait', durationMs: 10001 }], limits),
    /wait/
  )
  validateCaptureBudget(
    [{ action: 'capture', count: 12, intervalMs: 900 }],
    limits
  )
  assert.throws(
    () => validateCaptureBudget([{ action: 'hold', keys: ['Space'], durationMs: 10001 }], limits),
    /hold/
  )
  validateCaptureBudget([{ action: 'hold', keys: ['Space'], durationMs: 10000 }], limits)
})

test('all browser tools are sequential and reject unknown/text-only models before making requests', async () => {
  const oldUrl = process.env.PI_EPIC_BROWSER_URL
  const oldToken = process.env.PI_EPIC_BROWSER_TOKEN
  process.env.PI_EPIC_BROWSER_URL = 'http://127.0.0.1:1/scenario'
  process.env.PI_EPIC_BROWSER_TOKEN = 'test'
  const tools: ToolDefinition[] = []
  try {
    verifierTools({
      registerTool: (tool) => {
        tools.push(tool as unknown as ToolDefinition)
      },
    } as ExtensionAPI)
    assert.deepEqual(
      tools.map((t) => t.name),
      ['browser_verify', 'browser_video_frames', 'browser_conclude', 'browser_conclude_explicit']
    )
    const automatic = tools[2], explicit = tools[3]
    assert.doesNotMatch(JSON.stringify(automatic.parameters), /evidenceId|observations":|probeId|"evidence"/)
    assert.doesNotMatch(JSON.stringify(explicit.parameters), /evidenceId|observations":|probeId|"evidence"|targetIdentity/)
    assert.match(JSON.stringify(explicit.parameters), /"findings"/)
    assert.doesNotMatch(JSON.stringify(automatic.parameters), /"findings"/)
    const ctx = { model: { input: ['image'] } } as never
    await assert.rejects(automatic.execute('call', { evidenceIds: [] } as never, undefined, undefined, ctx), /browser_conclude_explicit/)
    await assert.rejects(explicit.execute('call', {} as never, undefined, undefined, ctx), /Explicit citations require/)
    for (const tool of tools) {
      assert.equal(tool.executionMode, 'sequential')
      for (const model of [undefined, { input: ['text'] }])
        await assert.rejects(
          tool.execute('call', {} as never, undefined, undefined, {
            model,
          } as never),
          /image-capable verifier model/
        )
    }
  } finally {
    if (oldUrl === undefined) delete process.env.PI_EPIC_BROWSER_URL
    else process.env.PI_EPIC_BROWSER_URL = oldUrl
    if (oldToken === undefined) delete process.env.PI_EPIC_BROWSER_TOKEN
    else process.env.PI_EPIC_BROWSER_TOKEN = oldToken
  }
})


test('likely failures require cited contradictions, uncertainty and a confirmation check', async t => {
  const f = await fixture(t)
  const suspectedFailure = {
    contradiction: 'Paddle stayed centered after repeated held arrow inputs.',
    uncertainty: 'Keyboard delivery to Phaser could not be confirmed.',
    confirmationCheck: 'Focus the canvas and record key state and paddle x before and after a held Right key.',
  }
  const conclusion: BrowserConclusion = {
    ...f.conclusion,
    outcome: 'likely-fail',
    explanation: suspectedFailure.contradiction,
    suspectedFailure,
    limitations: [suspectedFailure.uncertainty],
  }
  for (const field of ['contradiction', 'uncertainty', 'confirmationCheck'] as const) {
    await assert.rejects(f.conclude({ ...conclusion, suspectedFailure: { ...suspectedFailure, [field]: ' ' } }), /Likely-fail requires/)
  }
  await assert.rejects(f.conclude({ ...conclusion, suspectedFailure: undefined }), /Likely-fail requires/)
  await assert.rejects(f.conclude({ ...conclusion, evidenceIds: [] }), /recorded evidence/)
  await assert.rejects(f.conclude({ ...conclusion, basis: 'observations', evidenceIds: ['probe'] }), /measured observations/)
  await assert.rejects(f.conclude({ ...conclusion, gap: 'inconclusive' }), /Only inconclusive/)
  await assert.rejects(f.conclude({ ...conclusion, outcome: 'pass' }), /Only likely-fail.*Remove suspectedFailure for outcome pass/)
  const result = await f.conclude(conclusion)
  const plan = { version: 1, criterionVersion: 1, criteria: [{ id: 'AC1', text: f.options.obligation.expected }], obligations: [f.options.obligation] }
  assert.equal(result.outcome, 'likely-fail')
  assert.deepEqual(result.suspectedFailure, suspectedFailure)
  assert.deepEqual((await validateAcceptanceEvidence([result], plan, 'cycle', 1, f.root)).problems, [])
  const altered = { ...result, suspectedFailure: { ...suspectedFailure, confirmationCheck: 'Changed claim' } }
  assert.match((await validateAcceptanceEvidence([altered], plan, 'cycle', 1, f.root)).problems.join(' '), /Artifact does not establish/)
})

test('viewport pass preserves transient overflow and enforces the approved observation window', async t => {
  const f = await fixture(t)
  const bounds = f.options.obligation.viewportBounds = {
    viewports: [{ width: 360, height: 640 }], readiness: 'Canvas mounted',
    stabilization: 'Two frames', observationMs: 20, tolerancePx: 1, temporaryOverflow: 'allowed' as const,
  }
  f.probe.steps.unshift({ action: 'resize', width: 360, height: 640 })
  f.probe.observations.forEach((o, i) => {
    o.stepIndex++
    o.viewport = bounds.viewports[0]
    o.value = { overflowPx: i === 0 ? 50 : 0 }
  })
  f.conclusion.basis = 'observations'
  f.conclusion.temporalComparison = 'Only settled overflow is prohibited.'
  f.conclusion.observations.forEach((o, i) => {
    o.target = 'canvas'
    o.property = 'overflowPx'
    o.value = i === 0 ? '50' : '0'
  })
  const pass = await f.conclude(f.conclusion)
  assert.equal(pass.conclusion?.observations[0].value, '50')
  await assert.rejects(f.conclude({ ...f.conclusion, evidenceIds: ['after'] }), /Retain earlier/)
  f.probe.observations[1].viewport = { width: 900, height: 900 }
  await assert.rejects(f.conclude(f.conclusion), /does not match the approved viewport/)
  f.probe.observations[1].viewport = bounds.viewports[0]
  bounds.observationMs = 21
  await assert.rejects(f.conclude(f.conclusion), /immediate and settled/)
  f.options.obligation.viewportBounds = { ...bounds, temporaryOverflow: 'forbidden' }
  await assert.rejects(f.conclude(f.conclusion), /exceeds the approved tolerance/)
  const measurement = { target: 'canvas', targetIdentity: '#board', keys: ['overflowPx'] }
  for (const step of f.probe.steps) if (step.action === 'observe') step.measurement = measurement
  const automatic = () => concludeBrowserProbe({
    ...f.options, conclusion: { ...f.conclusion, observations: undefined, evidenceIds: undefined },
  })
  await assert.rejects(automatic(), /exceeds the approved tolerance/)
  f.options.obligation.viewportBounds = bounds
  await assert.rejects(automatic(), /immediate and settled/)
  bounds.observationMs = 20
  const measured = await automatic()
  assert.deepEqual(measured.conclusion?.observations.map(o => o.value), ['50', '0'])
})

test('structured cases bind named observations to fresh immutable probe records', async (t) => {
  const f = await fixture(t)
  f.options.obligation.specification = {
    target: 'Paddle',
    setup: 'Wait until playable',
    cases: [
      { id: 'desktop', input: 'Desktop' },
      { id: 'mobile', input: 'Mobile' },
    ],
    procedure: ['Measure position'],
    evidence: ['position'],
  }
  f.probe.artifact = path.join(f.root, 'movement-probe.json')
  await fs.writeFile(f.probe.artifact, JSON.stringify(f.probe))
  const ref = (id: string) => ({
    key: 'position',
    probeId: 'probe',
    evidenceId: id,
    property: 'x',
  })
  const c: BrowserConclusion = {
    ...f.conclusion,
    caseResults: [
      {
        caseId: 'desktop',
        outcome: 'pass',
        evidence: [ref('before'), ref('after')],
      },
      { caseId: 'mobile', outcome: 'pass', evidence: [ref('after')] },
    ],
  }
  const result = await f.conclude(c)
  const plan = {
    version: 1,
    criterionVersion: 1,
    criteria: [{ id: 'AC1', text: 'Movement' }],
    obligations: [f.options.obligation],
  }
  const validate = () =>
    validateAcceptanceEvidence([result], plan, 'cycle', 1, f.root)
  assert.deepEqual((await validate()).problems, [])
  assert.ok(c.caseResults)
  const spec = f.options.obligation.specification
  spec.cases[0].input = 'Changed input'
  assert.match((await validate()).problems.join(' '), /specification differs/)
  spec.cases[0].input = 'Desktop'
  const [desktop, mobile] = c.caseResults
  for (const [cases, pattern] of [
    [[desktop], /Missing case results: mobile/],
    [[desktop, desktop], /Duplicate or unknown case desktop/],
    [[desktop, { ...mobile, caseId: 'tablet' }], /unknown case tablet/],
    [
      [desktop, { ...mobile, evidence: [] }],
      /mobile lacks required evidence: position/,
    ],
    [
      [
        desktop,
        { ...mobile, evidence: [{ ...ref('after'), probeId: 'prior' }] },
      ],
      /Case mobile/,
    ],
    [
      [
        desktop,
        { ...mobile, evidence: [{ ...ref('after'), property: 'viewport' }] },
      ],
      /Case mobile/,
    ],
  ] satisfies [BrowserCaseResult[], RegExp][])
    await assert.rejects(f.conclude({ ...c, caseResults: cases }), pattern)
  const blocked = {
    ...desktop,
    outcome: 'inconclusive' as const,
    gap: 'Desktop unavailable',
    evidence: [],
  }
  await assert.rejects(
    f.conclude({ ...c, caseResults: [blocked, mobile] }),
    /disagrees.*Expected inconclusive.*desktop=inconclusive, mobile=pass/
  )
  assert.equal(
    (
      await f.conclude({
        ...c,
        outcome: 'inconclusive',
        gap: 'blocked',
        caseResults: [blocked, mobile],
      })
    ).outcome,
    'inconclusive'
  )
  assert.equal(
    (
      await f.conclude({
        ...c,
        outcome: 'fail',
        caseResults: [blocked, { ...mobile, outcome: 'fail' }],
      })
    ).outcome,
    'fail'
  )
  const suspectedFailure = {
    contradiction: 'Unexpected movement',
    uncertainty: 'Possible input delay',
    confirmationCheck: 'Measure delivery time',
  }
  await assert.rejects(
    f.conclude({
      ...c,
      outcome: 'likely-fail',
      suspectedFailure,
      caseResults: [blocked, { ...mobile, outcome: 'likely-fail' }],
    }),
    /requires suspectedFailure/
  )
  assert.equal(
    (
      await f.conclude({
        ...c,
        outcome: 'likely-fail',
        suspectedFailure,
        caseResults: [
          blocked,
          { ...mobile, outcome: 'likely-fail', suspectedFailure },
        ],
      })
    ).outcome,
    'likely-fail'
  )
  for (const corrupt of [
    { ...f.probe, attempt: 0 },
    {
      ...f.probe,
      observations: f.probe.observations.map((o) => ({ ...o, value: 1000 })),
    },
    {
      ...f.probe,
      observations: f.probe.observations.map((o) => ({
        ...o,
        kind: 'fixture',
      })),
    },
  ]) {
    await fs.writeFile(f.probe.artifact, JSON.stringify(corrupt))
    assert.match(
      (await validate()).problems.join(' '),
      /stale probe|current probe|differ from the measurements/
    )
  }
})

test('structured image observations bind the cited pixels at acceptance', async (t) => {
  const f = await fixture(t)
  const obligation = f.options.obligation
  obligation.specification = {
    target: 'Paddle',
    setup: 'Start the game',
    cases: [{ id: 'playing', input: 'Start playing' }],
    procedure: ['Inspect the paddle'],
    evidence: ['position'],
  }
  const imagePath = path.join(f.root, 'frame.png')
  await fs.writeFile(imagePath, 'original fixture pixels')
  f.probe.artifact = path.join(f.root, 'playing-probe.json')
  f.probe.images = [
    { id: 'screen', width: 320, height: 200, timestamp: 25, path: imagePath },
  ]
  await fs.writeFile(f.probe.artifact, JSON.stringify(f.probe))
  const result = await f.conclude({
    ...f.conclusion,
    basis: 'visual',
    evidenceIds: ['screen'],
    observations: [
      {
        target: 'paddle',
        targetIdentity: 'white paddle',
        evidenceId: 'screen',
        property: 'x',
        value: '40 px',
      },
    ],
    caseResults: [
      {
        caseId: 'playing',
        outcome: 'pass',
        evidence: [
          {
            key: 'position',
            probeId: 'probe',
            property: 'x',
            evidenceId: 'screen',
          },
        ],
      },
    ],
  })
  const plan = {
    version: 1,
    criterionVersion: 1,
    criteria: [{ id: 'AC1', text: 'Movement' }],
    obligations: [obligation],
  }
  const validate = () =>
    validateAcceptanceEvidence([result], plan, 'cycle', 1, f.root)
  assert.deepEqual((await validate()).problems, [])
  await fs.writeFile(imagePath, 'replaced fixture pixels')
  assert.match(
    (await validate()).problems.join(' '),
    /differ from the measurements/
  )
})

test('named samples preserve actual values, case bindings, temporal comparisons and artifact validation', async t => {
  const f = await fixture(t)
  const { obligation } = f.options
  obligation.specification = {
    target: 'Paddle', setup: 'Ready', cases: [{ id: 'desktop', input: 'Right' }],
    procedure: ['Track position'], evidence: ['x', 'visible'],
  }
  const measurement = { caseId: 'desktop', target: 'paddle', targetIdentity: '#paddle', keys: ['x', 'visible'] }
  f.probe.steps = [0, 1].map(() => ({ action: 'observe', expression: 'readPosition()', measurement }))
  f.probe.observations.forEach(o => { o.value = { x: o.value, visible: true } })
  f.probe.artifact = path.join(f.root, 'movement-probe.json')
  await fs.writeFile(f.probe.artifact, JSON.stringify(f.probe))
  const judgment = { ...f.conclusion, observations: undefined, evidenceIds: undefined }
  const submit = () => concludeBrowserProbe({ ...f.options, conclusion: judgment })
  const result = await submit()
  assert.deepEqual(result.conclusion?.evidenceIds, ['before', 'after'])
  assert.deepEqual(result.conclusion?.observations.map(o => o.value), ['40', 'true', '80', 'true'])
  assert.deepEqual(result.conclusion?.caseResults?.[0].evidence[3],
    { key: 'visible', probeId: 'probe', evidenceId: 'after', property: 'visible' })
  const plan = { version: 1, criterionVersion: 1, criteria: [{ id: 'AC1', text: obligation.expected }], obligations: [obligation] }
  assert.deepEqual((await validateAcceptanceEvidence([result], plan, 'cycle', 1, f.root)).problems, [])
  f.probe.runtimeErrors.push('uncaught error')
  await assert.rejects(submit(), /runtime errors/)
  f.probe.runtimeErrors = []
  f.probe.observations[0].value = { x: 0 }
  await assert.rejects(submit(), /must return visible/)
  f.probe.observations[0].value = { x: 0, visible: false }
  f.options.probes.push({ ...f.probe, id: 'other', invocationId: 'old' })
  assert.equal((await submit()).conclusion?.observations[1].value, 'false')
  f.options.probes[1].invocationId = 'invocation'
  await assert.rejects(submit(), /ambiguous evidence/)
})

test('measurement coverage is per case and never infers a mixed outcome', async t => {
  const f = await fixture(t)
  const { obligation } = f.options
  obligation.specification = {
    target: 'Paddle', setup: 'Ready', cases: [{ id: 'desktop', input: 'Right' }, { id: 'mobile', input: 'Touch' }],
    procedure: ['Track position'], evidence: ['x'],
  }
  const measurement = { caseId: 'desktop', target: 'paddle', targetIdentity: '#paddle', keys: ['x'] }
  const step = { action: 'observe' as const, expression: 'window.x', measurement }
  validateBrowserStep(step, 'step')
  validateMeasurement(step, obligation)
  assert.throws(() => validateMeasurement({ ...step, measurement: { ...measurement, caseId: 'wrong' } }, obligation), /caseId/)
  assert.throws(() => validateMeasurement({ ...step, measurement: { ...measurement, keys: ['y'] } }, obligation), /keys/)
  assert.throws(() => validateBrowserStep({ ...step, measurement: { ...measurement, keys: [] } }, 'step'))
  f.probe.steps = [step, step]
  const { coverage } = collectMeasurements(obligation, [f.probe])
  assert.equal(coverage.complete, false)
  assert.deepEqual(coverage.cases.map(item => item.missing), [[], ['x']])
  const judgment = { ...f.conclusion, observations: undefined, evidenceIds: undefined }
  await assert.rejects(concludeBrowserProbe({ ...f.options, conclusion: judgment }), /mobile lacks required evidence/)
  const mixed = { ...judgment, outcome: 'inconclusive' as const, gap: 'not_attempted' as const }
  await assert.rejects(concludeBrowserProbe({ ...f.options, conclusion: mixed }), /caseResults/)
  const result = await concludeBrowserProbe({ ...f.options, conclusion: { ...mixed, caseResults: [
    { caseId: 'desktop', outcome: 'pass' }, { caseId: 'mobile', outcome: 'inconclusive', gap: 'No touch input' },
  ] } })
  assert.deepEqual(result.conclusion?.caseResults?.map(c => c.evidence.length), [2, 0])
})


test('explicit conclusions report independent citation, case and review issues before writing evidence', async t => {
  const f = await fixture(t)
  f.options.obligation.specification = {
    target: 'Paddle', setup: 'Ready', procedure: ['Track motion'], evidence: ['x'],
    cases: [{ id: 'desktop', input: 'Right' }, { id: 'mobile', input: 'Touch' }],
  }
  const submission: BrowserConclusion = {
    ...f.conclusion, explanation: '', evidenceIds: ['before', 'stale'],
    selfCheck: { ...f.conclusion.selfCheck, reasoning: '', wouldPassIfBroken: true },
    caseResults: [
      { caseId: 'desktop', outcome: 'pass', evidence: [
        { key: 'y', probeId: 'unknown', evidenceId: 'before', property: 'y' },
        { key: 'x', probeId: 'probe', evidenceId: 'after', property: 'x' },
      ] },
      { caseId: 'mobile', outcome: 'pass', evidence: [] },
    ],
  }
  await assert.rejects(f.conclude(submission), error => {
    assert.ok(error instanceof BrowserValidationError)
    const paths = new Map(error.issues.map(issue => [issue.code, issue.path]))
    assert.equal(paths.get('MISSING_EXPLANATION'), 'explanation')
    assert.equal(paths.get('INVALID_REFERENCE'), 'evidenceIds')
    assert.equal(paths.get('UNKNOWN_PROBE'), 'caseResults[0].evidence[0].probeId')
    assert.equal(paths.get('UNKNOWN_KEY'), 'caseResults[0].evidence[0].key')
    assert.equal(paths.get('PROPERTY_MISMATCH'), 'caseResults[0].evidence[0].property')
    assert.equal(paths.get('UNCITED_EVIDENCE'), 'caseResults[0].evidence[1].evidenceId')
    assert.equal(paths.get('MISSING_KEYS'), 'caseResults[1].evidence')
    assert.equal(paths.get('INVALID_SELF_CHECK'), 'selfCheck')
    assert.equal(paths.get('NON_DISCRIMINATING_PROBE'), 'selfCheck.wouldPassIfBroken')
    assert.ok(error.issues.every(issue => issue.message.length))
    return true
  })
  assert.deepEqual(await fs.readdir(f.root), ['probe.json'])
})

test('automatic conclusions collect measurement and viewport gaps alongside judgment errors', async t => {
  const f = await fixture(t)
  f.options.obligation.viewportBounds = {
    viewports: [{ width: 360, height: 640 }, { width: 1280, height: 720 }],
    readiness: 'Ready', stabilization: 'Two frames', observationMs: 20,
    tolerancePx: 1, temporaryOverflow: 'allowed',
  }
  await assert.rejects(concludeBrowserProbe({
    ...f.options, conclusion: {
      ...f.conclusion, observations: undefined, evidenceIds: undefined,
      basis: 'observations', temporalComparison: undefined, gap: 'blocked',
    },
  }), error => {
    assert.ok(error instanceof BrowserValidationError)
    assert.ok(error.issues.some(issue => issue.code === 'NO_MEASUREMENTS'))
    assert.ok(error.issues.some(issue => issue.code === 'INVALID_GAP'))
    assert.ok(error.issues.some(issue => issue.code === 'MISSING_COMPARISON'))
    assert.deepEqual(error.issues.filter(issue => issue.code === 'MISSING_OVERFLOW_SAMPLES').map(issue => issue.path),
      ['viewportBounds.viewports[0]', 'viewportBounds.viewports[1]'])
    return true
  })
})

test('explicit findings bind shared samples once and persist the full review record', async t => {
  const { options, probe, root, conclusion } = await fixture(t)
  const { obligation } = options
  obligation.specification = {
    target: 'Paddle', setup: 'Ready', procedure: ['Track position'], evidence: ['x', 'visible'],
    cases: [{ id: 'move', input: 'Right' }, { id: 'end', input: 'Check limit' }],
  }
  probe.artifact = path.join(root, 'movement-probe.json')
  await fs.writeFile(probe.artifact, JSON.stringify(probe))
  const judgment = {
    obligationId: obligation.id, outcome: 'pass' as const, basis: 'motion' as const,
    explanation: conclusion.explanation, selfCheck: conclusion.selfCheck,
    temporalComparison: conclusion.temporalComparison, limitations: [],
    target: 'paddle at window.paddle',
    findings: [
      { ref: 'before', key: 'x', value: '40 CSS pixels', caseIds: ['move'] },
      { ref: 'after', key: 'x', value: '80 CSS pixels', caseIds: ['move', 'end'] },
      { ref: 'after', key: 'visible', value: 'yes', caseIds: ['move', 'end'] },
    ],
  }
  const submit = (updates: Partial<typeof judgment>) =>
    concludeBrowserProbe({ ...options, conclusion: { ...judgment, ...updates } })
  await assert.rejects(submit({ target: '' }), /Describe the target/)
  await assert.rejects(submit({ findings: judgment.findings.slice(0, 2) }), /lacks required evidence: visible/)
  await assert.rejects(submit({ findings: [...judgment.findings, judgment.findings[0]] }), /each ref and key once/)
  await assert.rejects(submit({ findings: judgment.findings.map(item => ({ ...item, caseIds: ['foreign'] })) }), /Choose cases/)
  await assert.rejects(submit({ findings: judgment.findings.map(item => ({ ...item, key: 'wrong' })) }), /approved key/)
  await assert.rejects(submit({ findings: judgment.findings.map(item => ({ ...item, target: item.ref })) }), /same target identity/)
  await assert.rejects(submit({ selfCheck: { ...judgment.selfCheck, wouldPassIfBroken: true } }), /broken/)
  assert.ok(!(await fs.readdir(root)).some(name => name.endsWith('-conclusion.json')))
  const context = { ref: 'before', key: 'initial bounds', value: 'inside viewport', caseIds: [] }
  await assert.rejects(submit({ findings: [...judgment.findings.slice(0, 2), { ...context, key: 'visible' }] }), /lacks required evidence: visible/)
  const result = await submit({ findings: [...judgment.findings, context] })
  const saved = result.conclusion
  assert.ok(saved)
  assert.ok(!('findings' in saved) && !('target' in saved))
  assert.deepEqual(saved.evidenceIds, ['before', 'after'])
  assert.equal(saved.observations.length, 4)
  assert.equal(saved.observations[3].property, context.key)
  assert.equal(saved.observations[0].targetIdentity, judgment.target)
  assert.deepEqual(saved.caseResults?.map(c => c.evidence.length), [3, 2])
  assert.deepEqual(saved.caseResults?.[1].evidence[0], {
    key: 'x', property: 'x', probeId: probe.id, evidenceId: 'after', targetIdentity: judgment.target,
  })
  const plan = { version: 1, criterionVersion: 1, criteria: [{ id: 'AC1', text: obligation.expected }], obligations: [obligation] }
  assert.deepEqual((await validateAcceptanceEvidence([result], plan, 'cycle', 1, root)).problems, [])
})

test('explicit findings preserve case outcomes and keep the original case when sharing measurements', async t => {
  const { options, probe, root, conclusion } = await fixture(t)
  const { obligation } = options
  obligation.specification = {
    target: 'Paddle', setup: 'Ready', procedure: ['Track position'], evidence: ['x'],
    cases: [{ id: 'left', input: 'Left' }, { id: 'right', input: 'Right' }],
  }
  probe.steps[0] = { action: 'observe', expression: 'window.paddle.x',
    measurement: { caseId: 'left', target: 'paddle', targetIdentity: 'window.paddle', keys: ['x'] } }
  probe.artifact = path.join(root, 'movement-probe.json')
  await fs.writeFile(probe.artifact, JSON.stringify(probe))
  const finding = { ref: 'before', key: 'x', value: '40 CSS pixels', target: 'window.paddle' }
  const judgment = {
    obligationId: obligation.id, outcome: 'inconclusive' as const, gap: 'inconclusive' as const,
    basis: 'observations' as const, explanation: 'Right was not observed.', selfCheck: conclusion.selfCheck,
    limitations: ['Right unavailable'], findings: [finding],
    caseResults: [
      { caseId: 'left', outcome: 'pass' as const },
      { caseId: 'right', outcome: 'inconclusive' as const, gap: 'No sample' },
    ],
  }
  await assert.rejects(concludeBrowserProbe({ ...options, conclusion: {
    ...judgment, findings: [{ ...finding, caseIds: ['right'] }],
  } }), /belongs to left/)
  await assert.rejects(concludeBrowserProbe({ ...options, conclusion: {
    ...judgment, findings: [{ ...finding, ref: 'after' }],
  } }), /List the cases/)
  await assert.rejects(concludeBrowserProbe({ ...options, conclusion: {
    ...judgment, caseResults: undefined,
  } }), /Supply caseResults/)
  const shared = await concludeBrowserProbe({ ...options, conclusion: {
    ...judgment, findings: [{ ...finding, caseIds: ['left', 'right'] }],
  } })
  assert.deepEqual(shared.conclusion?.caseResults?.map(c => c.evidence[0].evidenceId), ['before', 'before'])
  const result = await concludeBrowserProbe({ ...options, conclusion: judgment })
  assert.deepEqual(result.conclusion?.caseResults?.map(c => [c.outcome, c.evidence.length]),
    [['pass', 1], ['inconclusive', 0]])
})

test('explicit motion preserves one measured property across distinct approved keys', async t => {
  const { options, conclusion } = await fixture(t)
  options.obligation.specification = {
    target: 'Paddle', setup: 'Ready', procedure: ['Move right'], evidence: ['initialX', 'finalX'],
    cases: [{ id: 'move', input: 'Right' }],
  }
  const judgment = {
    obligationId: options.obligation.id, outcome: 'pass' as const, basis: 'motion' as const,
    explanation: conclusion.explanation, temporalComparison: conclusion.temporalComparison,
    selfCheck: conclusion.selfCheck, limitations: [], target: 'window.paddle',
    findings: [
      { ref: 'before', key: 'initialX', property: 'x', value: '40 px' },
      { ref: 'after', key: 'finalX', property: 'x', value: '80 px' },
    ],
  }
  const result = await concludeBrowserProbe({ ...options, conclusion: judgment })
  assert.deepEqual(result.conclusion?.observations.map(o => o.property), ['x', 'x'])
  assert.deepEqual(result.conclusion?.caseResults?.[0].evidence.map(e => [e.key, e.property]),
    [['initialX', 'x'], ['finalX', 'x']])
  judgment.findings[1].property = 'y'
  await assert.rejects(concludeBrowserProbe({ ...options, conclusion: judgment }), /same target identity/)
})

test('one image can support distinct targets with the same case evidence key', async t => {
  const { options, root, probe, conclusion } = await fixture(t)
  const { obligation } = options
  obligation.specification = {
    target: 'Buttons', setup: 'Ready', procedure: ['Check visibility'], evidence: ['visible'],
    cases: [{ id: 'start', input: 'Start shown' }, { id: 'stop', input: 'Stop hidden' }],
  }
  const imagePath = path.join(root, 'buttons.png')
  probe.artifact = path.join(root, 'buttons-probe.json')
  await fs.writeFile(imagePath, 'fixture pixels')
  probe.images = [{ id: 'screen', width: 320, height: 200, timestamp: 25, path: imagePath }]
  await fs.writeFile(probe.artifact, JSON.stringify(probe))
  const judgment = {
    obligationId: obligation.id, outcome: 'pass' as const, basis: 'visual' as const,
    explanation: 'Only Start is shown.', selfCheck: conclusion.selfCheck, limitations: [], target: '#start',
    findings: [
      { ref: 'screen', key: 'visible', value: 'yes', caseIds: ['start'] },
      { ref: 'screen', key: 'visible', value: 'no', caseIds: ['stop'], target: '#stop' },
    ],
  }
  const result = await concludeBrowserProbe({ ...options, conclusion: judgment })
  const plan = { version: 1, criterionVersion: 1, criteria: [{ id: 'AC1', text: obligation.expected }], obligations: [obligation] }
  assert.deepEqual((await validateAcceptanceEvidence([result], plan, 'cycle', 1, root)).problems, [])
  assert.deepEqual(result.conclusion?.evidenceIds, ['screen'])
  const lines = caseReportLines({ plan, evidenceReviews: [] } as unknown as VerificationCycle, result)
  assert.match(lines.join('\n'), /Case start.*#start, visible = yes.*Case stop.*#stop, visible = no/s)
  judgment.findings[1].target = '#start'
  await assert.rejects(concludeBrowserProbe({ ...options, conclusion: judgment }), /once per target/)
})
