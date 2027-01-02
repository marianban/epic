import { AcceptanceDraft } from '../pi/extensions/epic/acceptance-draft.ts'
import { submissionIssues } from '../pi/extensions/epic/submission-diagnostics.ts'
import { executionInstructions } from '../pi/extensions/epic/verification-runtime.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createActor, waitFor, type SnapshotFrom } from 'xstate'
import type { ExtensionContext } from '@earendil-works/pi-coding-agent'
import {
  AcceptancePlanningError,
  prepareAcceptancePlan,
  type AcceptancePlanningDependencies,
} from '../pi/extensions/epic/acceptance-planning.ts'
import {
  PlanValidationError,
  parseVerificationPlan,
  scenarioPlanningPrompt,
  validateSubmittedPlan,
  validateBrowserStep,
  validateVerificationPlan,
} from '../pi/extensions/epic/verification-plan.ts'
import { createEpicServices } from '../pi/extensions/epic/services.ts'
import { resolveEpicConfiguration } from '../pi/extensions/epic/configuration.ts'
import { createEpicState } from '../pi/extensions/epic/state.ts'
import {
  VerificationStore,
  taskVerificationPath,
} from '../pi/extensions/epic/verification-store.ts'
import {
  appendEvent,
  loadEpicEvents,
  parsePersistedEpicEnvelope,
  persistImmutableJsonArtifact,
} from '../pi/extensions/epic/persistence.ts'
import { createTaskExecutionMachine } from '../pi/extensions/epic/machines/task-execution-machine.ts'
import { createEpicMachine } from '../pi/extensions/epic/machines/epic-machine.ts'
import { projectActorSystemSnapshot } from '../pi/extensions/epic/machines/actor-system-projection.ts'
import { createEpicRuntime } from '../pi/extensions/epic/runtime.ts'
import { projectDashboardState } from '../pi/extensions/epic/dashboard/projection.ts'
import { formatEscalationMessage } from '../pi/extensions/epic/epic.ts'
import type { AgentRunResult } from '../pi/extensions/epic/agents.ts'
import { browserActionContracts } from '../pi/extensions/epic/verification-contract.ts'
import {
  type AcceptancePlanContext,
  type AcceptancePlanOutcome,
} from '../pi/extensions/epic/acceptance-plan-session.ts'
import { AgentRunFailure } from '../pi/extensions/epic/agent-run-failure.ts'
import type { EpicDomainState } from '../pi/extensions/epic/types.ts'
import type { VerificationPlan } from '../pi/extensions/epic/verification-types.ts'

const clock = {
  now: () => '2026-10-04T16:33:34.000Z',
  nowMs: () => Date.parse('2026-10-04T16:33:34.000Z'),
}
const timer = { setTimeout, clearTimeout }
const criteria = [{ id: 'task-1:AC1', text: 'Host container exists.' }]
function validPlan(): VerificationPlan {
  return {
    version: 1,
    criterionVersion: 1,
    criteria,
    obligations: [
      {
        id: 'task-1:AC1:O1',
        criterionId: criteria[0].id,
        expected: 'Host container exists.',
        method: 'agent_browser',
        steps: [
          {
            action: 'inspect',
            expression: "document.querySelector('#game-container') !== null",
          },
        ],
      },
    ],
  }
}
function malformedPlan(): string {
  const value = validPlan()
  return JSON.stringify({
    ...value,
    obligations: [
      {
        ...value.obligations[0],
        steps: [
          { inspect: "document.querySelector('#game-container') !== null" },
        ],
      },
    ],
  })
}
const ctx = {
  ui: { notify: () => undefined, setStatus: () => undefined },
} as unknown as ExtensionContext

function reviewResult(
  disposition: 'initial' | 'open' | 'resolved' | 'approved'
) {
  const approved = disposition === 'approved' || disposition === 'resolved'
  const value = {
    approved,
    summary: approved
      ? 'The check directly inspects the host.'
      : 'Wrong target.',
    inspectedObligationIds: ['task-1:AC1:O1'],
    reconciliation:
      disposition === 'initial' || disposition === 'approved'
        ? []
        : [
            {
              id: 'F1.1',
              disposition,
              evidence: approved
                ? 'Selector checks the host.'
                : 'Still checks the footer.',
            },
          ],
    findings: approved
      ? []
      : [
          {
            id: disposition === 'initial' ? 'new:1' : 'F1.1',
            obligationId: 'task-1:AC1:O1',
            problem: 'Wrong selector.',
            evidence: 'The selector matches the footer.',
            requiredFix: 'Inspect the game container.',
          },
        ],
  }
  return {
    role: 'verification-plan-reviewer',
    exitCode: 0,
    output: '',
    stderr: '',
    stdoutLogPath: 'reviewer.log',
    submission: { kind: 'acceptance_plan_review', value },
  } satisfies AgentRunResult
}
const approval = reviewResult('approved')
const rejection = reviewResult('initial')
const unresolved = reviewResult('open')
const resolved = reviewResult('resolved')

async function fixture(
  t: TestContext,
  responses: (string | Error | Partial<AgentRunResult>)[]
) {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'epic-acceptance-planning-')
  )
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const configuration = await resolveEpicConfiguration(root)
  const { domain: state, metadata } = createEpicState(
    root,
    'Build host',
    clock.now(),
    configuration
  )
  state.tasks = [
    {
      id: 'task-1',
      title: 'Build host',
      objective: 'Build host',
      files: { context: [], expectedChanges: ['index.html'] },
      implementation: ['Create host'],
      acceptanceCriteria: criteria.map((criterion) => criterion.text),
      verification: [],
      manualReviewSteps: ['Inspect host'],
      risks: [],
      requiredChecks: [],
      deferredChecks: [],
      reason: 'Host slice',
    },
  ]
  state.planApproved = true
  const store = new VerificationStore(taskVerificationPath(state), clock)
  const prompts: string[] = []
  const contexts: AcceptancePlanContext[] = []
  const reviews: AgentRunResult[] = []
  const reviewPrompts: string[] = []
  const allowances: number[] = []
  const work = { implement: 0, verify: 0, finalize: 0 }
  const services = createEpicServices(
    ctx,
    () => ({ stage: 'planning_acceptance', wait: 'active' }),
    clock,
    configuration,
    {
      timer,
      runAgentActor: async (options) => {
        if (options.role === 'verification-plan-reviewer') {
          assert.equal(
            options.profile.systemPromptPath,
            '.pi/agents/verification-plan-reviewer.md'
          )
          assert.deepEqual(options.profile.tools, [
            'read',
            'grep',
            'find',
            'ls',
          ])
          assert.equal(options.submission?.kind, 'acceptance_plan_review')
          assert.deepEqual(
            options.submission.scope,
            JSON.parse(
              options.prompt.slice(options.prompt.lastIndexOf('\n') + 1)
            ).scope
          )
          assert.deepEqual(options.submission.scope.ids, ['task-1:AC1:O1'])
          assert.equal(options.profile.readOnly, true)
          assert.equal(options.bridge, undefined)
          reviewPrompts.push(options.prompt)
          return reviews.shift() ?? approval
        }
        assert.equal(options.role, 'verification-planner')
        assert.equal(
          options.profile.systemPromptPath,
          '.pi/agents/verification-planner.md'
        )
        assert.equal(options.bridge, undefined)
        prompts.push(options.prompt)
        assert.ok(options.acceptancePlan)
        allowances.push(options.acceptancePlan.maxSubmissions)
        contexts.push(options.acceptancePlan)
        let response = responses.shift()
        assert.notEqual(
          response,
          undefined,
          'Unexpected extra planner invocation'
        )
        if (response instanceof Error) throw response
        let acceptancePlan: AcceptancePlanOutcome | undefined
        if (typeof response === 'string') {
          acceptancePlan = { submissions: [], exhausted: false }
          while (typeof response === 'string') {
            let args: unknown
            try {
              args = JSON.parse(response) as unknown
            } catch {
              args = {}
            }
            // Model planner outcomes here. The Pi integration tests exercise the actual edit protocol.
            const outcome: AcceptancePlanOutcome = acceptancePlan
            const callId = 'call-' + (outcome.submissions.length + 1)
            try {
              outcome.plan = validateSubmittedPlan(
                args,
                options.acceptancePlan.criteria,
                options.acceptancePlan.criterionVersion,
                options.acceptancePlan.scenarioVersion
              )
              outcome.submissions.push({ callId, accepted: true, issues: [] })
              delete outcome.lastRejection
            } catch (error) {
              const issues = submissionIssues(error, args)
              outcome.submissions.push({ callId, accepted: false, issues })
              outcome.lastRejection = { args, issues }
              outcome.exhausted =
                outcome.submissions.length ===
                options.acceptancePlan.maxSubmissions
            }
            const submission = outcome.submissions.at(-1)
            assert.ok(submission)
            await options.onPlanSubmission?.(
              submission,
              outcome.submissions.length,
              path.join(
                root,
                `verification-planner-${prompts.length}.stdout.log`
              )
            )
            if (outcome.plan || outcome.exhausted) break
            response = responses.shift()
            assert.equal(
              typeof response,
              'string',
              'Expected a correction within the same invocation'
            )
          }
        }
        return {
          role: 'verification-planner',
          exitCode: 0,
          output: '',
          acceptancePlan: acceptancePlan ?? {
            submissions: [],
            exhausted: false,
          },
          stderr: '',
          stdoutLogPath: path.join(
            root,
            `verification-planner-${prompts.length}.stdout.log`
          ),
          ...(typeof response === 'object' ? response : {}),
        }
      },
    }
  )
  services.implement = async (current) => {
    work.implement++
    return {
      ...current,
      implementationAttempt: current.implementationAttempt + 1,
    }
  }
  services.verifyTask = async (current) => {
    work.verify++
    return { ...current, verificationReadiness: 'verified' }
  }
  services.finalizeTask = async () => {
    work.finalize++
    throw new Error('Unexpected review finalization')
  }
  const actor = createActor(createTaskExecutionMachine(services), {
    input: { domain: state },
  }).start()
  t.after(() => actor.stop())
  return {
    root,
    state,
    metadata,
    configuration,
    store,
    services,
    actor,
    prompts,
    reviews,
    reviewPrompts,
    allowances,
    work,
    contexts,
    responses,
  }
}

test('planner contract includes valid draft edits and browser action examples', () => {
  const prompt = scenarioPlanningPrompt(criteria)
  assert.ok(prompt.includes(executionInstructions))
  assert.match(prompt, /Never invent tolerances, thresholds, timing constraints/)
  assert.match(prompt, /unsupported assumption, choose another way/)
  assert.match(prompt, /Leave probe details.*to the verifier/)
  assert.match(prompt, /validate_verification_checks/)
  assert.match(prompt, /fs.readFile requires a callback/)
  assert.match(prompt, /inspect must return literal true/)
  assert.doesNotMatch(prompt, /Complete example|criterionVersion/)
  assert.match(prompt, /replace_obligation/)
  const methodsLine = prompt
    .split('\n')
    .find((line) => line.startsWith('Method examples'))
  assert.ok(methodsLine)
  const methods = JSON.parse(
    methodsLine.slice(methodsLine.indexOf(': ') + 2)
  ) as Record<string, unknown>[]
  const draft = new AcceptanceDraft({
    criteria: [{ id: 'example:AC1', text: 'Example' }],
    criterionVersion: 1,
    scenarioVersion: 1,
    maxSubmissions: 1,
  })
  for (const obligation of methods)
    draft.prepare('add_obligation', obligation).commit()
  const plan = draft.submit({})
  const stepsLine = prompt
    .split('\n')
    .find((line) => line.startsWith('Browser step examples'))
  assert.ok(stepsLine)
  const steps = JSON.parse(stepsLine.slice(stepsLine.indexOf(': ') + 2)) as {
    action: string
  }[]
  steps.forEach((step, index) =>
    validateBrowserStep(step, `examples[${index}]`)
  )
  const expectedActions = Object.keys(browserActionContracts)
  assert.deepEqual(
    [...new Set(steps.map((step) => step.action))].sort(),
    expectedActions.sort()
  )
  assert.match(prompt, /independently decidable assertion/)
  assert.match(prompt, /explicit viewport containment/)
  assert.match(prompt, /single pass rule/)
  const browserMethod = plan.obligations.find(
    (method) => method.method === 'agent_browser'
  )
  assert.ok(browserMethod)
  assert.equal(Object.hasOwn(browserMethod, 'steps'), false)
  assert.equal(Object.hasOwn(browserMethod, 'viewportBounds'), false)
  assert.deepEqual(
    browserMethod.specification?.cases.map((c) => c.id),
    ['case-1', 'case-2']
  )
  assert.ok(browserMethod.specification)
  assert.match(
    browserMethod.specification.procedure[0],
    /two consecutive frames/
  )
  assert.match(browserMethod.expected, /viewportWidth .*<= 2 CSS pixels/)
  assert.deepEqual(browserMethod.specification?.evidence, [
    'actualViewport',
    'firstBounds',
    'secondBounds',
    'offsetPx',
  ])
  assert.match(prompt, /"action":"inspect","expression"/)
  assert.match(prompt, /Call submit_acceptance_plan/)
})

test('the Arkanoid browser-step shape reports an exact field path and never normalizes it', () => {
  assert.throws(
    () =>
      validateVerificationPlan(
        parseVerificationPlan(malformedPlan()),
        criteria,
        1
      ),
    (error) => {
      assert.ok(error instanceof PlanValidationError)
      assert.deepEqual(
        error.issues.map(({ path, code }) => ({ path, code })),
        [{ path: 'obligations[0].steps[0].action', code: 'unknown_action' }]
      )
      assert.match(error.message, /action/)
      return true
    }
  )
  for (const output of [
    JSON.stringify(validPlan()) + ']}',
    '```json\n' + JSON.stringify(validPlan()) + '\n```',
    '[]',
  ]) {
    assert.throws(
      () =>
        validateVerificationPlan(parseVerificationPlan(output), criteria, 1),
      PlanValidationError
    )
  }
})

test('failed agent telemetry is persisted before the invocation failure propagates', async (t) => {
  const telemetry = {
    stdoutLogPath: '/tmp/reviewer.stdout.log',
    provider: 'measured-provider',
    model: 'measured-model',
    usage: { totalTokens: 15, incomplete: true },
  }
  const f = await fixture(t, [
    new AgentRunFailure(new Error('Agent timed out'), telemetry),
  ])
  await assert.rejects(
    f.services.prepareVerification(f.state),
    /Agent timed out/
  )
  const finished = (await loadEpicEvents(f.state)).find(
    (event) => event.type === 'agent_finished'
  )
  assert.ok(finished)
  assert.equal(finished.payload.exitCode, 1)
  for (const [key, value] of Object.entries(telemetry))
    assert.deepEqual(finished.payload[key], value)
})

test('first-attempt success freezes a plan before implementation without charging verification', async (t) => {
  const f = await fixture(t, [JSON.stringify(validPlan())])
  f.actor.send({ type: 'TASK.APPROVE' })
  await waitFor(f.actor, (snapshot) => snapshot.matches('awaitingReview'), {
    timeout: 2_000,
  })
  const record = await f.store.read()
  assert.deepEqual(record.plan, validPlan())
  assert.deepEqual(f.work, { implement: 1, verify: 1, finalize: 0 })
  assert.deepEqual(record.invocations, [])
  assert.equal(record.startedAt, undefined)
  assert.equal(record.deadline, undefined)
  const events = await loadEpicEvents(f.state)
  const accepted = events.find(
    (event) => event.type === 'acceptance_plan_accepted'
  )
  const finished = events.find((event) => event.type === 'agent_finished')
  assert.ok(accepted)
  assert.equal(accepted.payload.attempt, 1)
  assert.equal(accepted.payload.invocationId, finished?.payload.invocationId)
  assert.equal(accepted.payload.stdoutLogPath, finished?.payload.stdoutLogPath)
})

test('semantic review returns defects to the planner and only freezes the approved revision', async (t) => {
  const wrong = JSON.stringify(validPlan()).replace(
    '#game-container',
    '#footer'
  )
  const f = await fixture(t, [
    malformedPlan(),
    wrong,
    JSON.stringify(validPlan()),
  ])
  f.reviews.push(rejection, resolved)
  await f.services.prepareVerification(f.state)
  assert.deepEqual(f.allowances, [5, 3])
  for (const prompt of f.reviewPrompts) {
    assert.match(prompt, /Reject only material defects/)
    assert.match(
      prompt,
      /Exclude speculative edge cases, preferences and extra requirements/
    )
    assert.match(prompt, /all identifiable blockers/)
  }
  assert.match(f.reviewPrompts[0], /Create host/)
  assert.match(f.reviewPrompts[0], /#footer/)
  const revisionData = f.prompts[1].split('\n').at(-1)
  assert.ok(revisionData)
  const revision = JSON.parse(revisionData)
  assert.deepEqual(revision.review.findings, [
    { ...rejection.submission.value.findings[0], id: 'F1.1' },
  ])
  assert.doesNotMatch(f.prompts[1], /semantic_review/)
  assert.match(f.prompts[1], /Inspect the game container/)
  assert.match(f.reviewPrompts[1], /#game-container/)
  const record = await f.store.read()
  assert.deepEqual(
    record.plans.map((entry) => entry.plan),
    [validPlan()]
  )
  const events = await loadEpicEvents(f.state)
  assert.deepEqual(
    events
      .filter((e) => e.type === 'acceptance_plan_reviewed')
      .map((e) => [e.payload.attempt, e.payload.revision, e.payload.approved]),
    [
      [2, 1, false],
      [3, 2, true],
    ]
  )
  await f.services.prepareVerification(f.state)
  assert.equal(f.reviewPrompts.length, 2)
})

test('format 4 preflight leaves the ledger and planning history untouched', async (t) => {
  const f = await fixture(t, [])
  const data = JSON.stringify({ formatVersion: 4 })
  await fs.mkdir(path.dirname(f.store.file), { recursive: true })
  await fs.writeFile(f.store.file, data)
  const before = await loadEpicEvents(f.state)
  await assert.rejects(f.services.prepareVerification(f.state), (error) => {
    assert.ok(error instanceof Error && error.message.includes(f.store.file))
    assert.match(error.message, /format: 4; required 5/)
    return true
  })
  assert.equal(await fs.readFile(f.store.file, 'utf8'), data)
  assert.deepEqual(await loadEpicEvents(f.state), before)
  assert.equal(f.prompts.length, 0)
})

test('resume after final rejection restores the candidate and resets submission allowances', async (t) => {
  const f = await fixture(t, [
    ...Array<string>(4).fill(malformedPlan()),
    JSON.stringify(validPlan()).replace('#game-container', '#footer'),
    JSON.stringify(validPlan()),
  ])
  f.reviews.push(rejection, resolved)
  f.actor.send({ type: 'TASK.APPROVE' })
  await waitFor(f.actor, (s) => s.matches('acceptancePlanningFailed'), {
    timeout: 2000,
  })
  assert.match(
    f.actor.getSnapshot().context.failureReason ?? '',
    /Wrong selector/
  )
  assert.equal(f.work.implement, 0)
  assert.equal((await f.store.read()).plan, undefined)
  assert.equal(f.reviewPrompts.length, 1)
  f.actor.send({ type: 'EPIC.RESUME' })
  await waitFor(f.actor, (s) => s.matches('awaitingReview'), { timeout: 2000 })
  assert.equal(f.reviewPrompts.length, 2)
  assert.deepEqual(f.allowances, [5, 5])
  assert.match(f.prompts[1], /#footer/)
  assert.match(f.prompts[1], /F1\.1/)
  assert.match(f.reviewPrompts[1], /Revision review/)
  const events = await loadEpicEvents(f.state)
  const batches = events.filter(
    (e) => e.type === 'acceptance_plan_batch_started'
  )
  assert.deepEqual(
    batches.map((e) => [e.payload.attempt, e.payload.revision]),
    [
      [0, 1],
      [0, 2],
    ]
  )
  assert.notEqual(batches[0].payload.batchId, batches[1].payload.batchId)
  const record = await f.store.read()
  assert.equal(record.pendingReview, undefined)
  assert.deepEqual(
    record.plans.map((entry) => entry.plan),
    [validPlan()]
  )
  assert.equal(f.work.implement, 1)
})

test('resumed review retains resolved evidence and stable IDs through a later local failure', async (t) => {
  const plan = JSON.stringify(validPlan())
  const f = await fixture(t, [plan, plan, malformedPlan(), plan])
  f.state.maxAcceptancePlanRepairs = 0
  const another = {
    ...rejection.submission.value.findings[0],
    problem: 'Missing visibility assertion.',
    justification: 'The changed selector also matches hidden hosts.',
  }
  f.reviews.push(
    rejection,
    {
      ...rejection,
      submission: {
        kind: 'acceptance_plan_review',
        value: {
          ...rejection.submission.value,
          findings: [another],
          reconciliation: resolved.submission.value.reconciliation,
        },
      },
    },
    {
      ...resolved,
      submission: {
        kind: 'acceptance_plan_review',
        value: {
          ...resolved.submission.value,
          reconciliation: [
            {
              id: 'F2.1',
              disposition: 'resolved',
              evidence: 'Visibility checked.',
            },
          ],
        },
      },
    }
  )
  for (let i = 0; i < 3; i++)
    await assert.rejects(
      f.services.prepareVerification(f.state),
      AcceptancePlanningError
    )
  const record = await f.store.read()
  assert.equal(record.pendingReview?.revision, 3)
  assert.deepEqual(record.plans, [])
  assert.equal(record.plan, undefined)
  await f.services.prepareVerification(f.state)
  assert.ok(!f.prompts[3].includes(malformedPlan()))
  assert.deepEqual(f.contexts[3].draft, record.pendingReview?.previous?.plan)
  assert.ok(
    f.prompts[3].includes(JSON.stringify(record.pendingCorrection?.issues))
  )
  assert.equal((await f.store.read()).pendingCorrection, undefined)
  assert.match(f.prompts[3], /Selector checks the host/)
  assert.match(f.prompts[3], /Missing visibility assertion/)
  const review = JSON.parse(f.reviewPrompts[2].split('\n').at(-1) ?? '')
  assert.equal(review.revision, 3)
  assert.deepEqual(review.scope.openIds, ['F2.1'])
  assert.deepEqual(review.scope.resolvedIds, ['F1.1'])
  assert.equal(review.resolved[0].resolution, 'Selector checks the host.')
  assert.equal((await f.store.read()).pendingReview, undefined)
})

test('a stale correction stops retry before invoking the planner', async (t) => {
  const f = await fixture(t, [malformedPlan()])
  f.state.maxAcceptancePlanRepairs = 0
  await assert.rejects(
    f.services.prepareVerification(f.state),
    AcceptancePlanningError
  )
  const record = await f.store.read()
  assert.ok(record.pendingCorrection)
  record.pendingCorrection.scenarioVersion++
  await f.store.write(record)
  await assert.rejects(
    f.services.prepareVerification(f.state),
    /stale pending acceptance correction/
  )
  assert.equal(f.prompts.length, 1)
})

test('stale or corrupt pending reviews stop before another planner invocation', async (t) => {
  const f = await fixture(t, [JSON.stringify(validPlan())])
  f.state.maxAcceptancePlanRepairs = 0
  f.reviews.push(rejection)
  await assert.rejects(
    f.services.prepareVerification(f.state),
    /Wrong selector/
  )
  const record = await f.store.read()
  assert.ok(record.pendingReview?.previous)
  await f.store.write({ ...record, criterionVersion: 2 })
  await assert.rejects(
    f.services.prepareVerification(f.state),
    /frozen criterion version/
  )
  record.pendingReview.previous.review.findings[0].id = 'F2.1'
  await f.store.write(record)
  await assert.rejects(
    f.services.prepareVerification(f.state),
    /Invalid pending acceptance finding ID/
  )
  assert.equal(f.prompts.length, 1)
})

test('missing, incomplete, contradictory and failed reviews cannot approve a plan', async (t) => {
  const f = await fixture(t, Array<string>(4).fill(JSON.stringify(validPlan())))
  for (const review of [
    { ...approval, submission: undefined },
    {
      ...approval,
      submission: {
        kind: 'acceptance_plan_review' as const,
        value: {
          approved: true,
          summary: 'OK',
          reconciliation: [],
          inspectedObligationIds: [],
          findings: [],
        },
      },
    },
    {
      ...approval,
      submission: {
        kind: 'acceptance_plan_review' as const,
        value: {
          approved: false,
          summary: 'OK',
          reconciliation: [],
          inspectedObligationIds: ['task-1:AC1:O1'],
          findings: [],
        },
      },
    },
    { ...approval, exitCode: 1 },
  ]) {
    f.reviews.push(review)
    await assert.rejects(
      f.services.prepareVerification(f.state),
      AcceptancePlanningError
    )
    assert.equal((await f.store.read()).plan, undefined)
  }
  assert.equal(f.reviewPrompts.length, 4)
})

test('syntax rejections retain IDs and diagnostics in one counted submission', async (t) => {
  const bad = {
    ...validPlan(),
    obligations: [
      { kind: 'node', source: 'return (' },
      { kind: 'shell', commandProtocol: 'verdict-v1', command: 'if true' },
    ].map((execution) => ({
      id: execution.kind,
      execution,
      method: 'static',
      criterionId: criteria[0].id,
      expected: criteria[0].text,
    })),
  }
  const f = await fixture(t, [JSON.stringify(bad), JSON.stringify(validPlan())])
  await f.services.prepareVerification(f.state)
  const events = await loadEpicEvents(f.state)
  const rejected = events.filter(
    (e) => e.type === 'acceptance_plan_attempt_rejected'
  )
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].payload.attempt, 1)
  assert.equal(
    events.find((e) => e.type === 'acceptance_plan_accepted')?.payload.attempt,
    2
  )
  assert.equal(f.prompts.length, 1)
  const issues = rejected[0].payload.issues as PlanValidationError['issues']
  assert.deepEqual(
    issues.map((i) => [i.path, i.code]),
    [
      ['obligations[0].execution.source', 'invalid_javascript'],
      ['obligations[1].execution.command', 'invalid_shell_syntax'],
    ]
  )
  assert.match(issues[0].message, /Check node: .*Expected a valid async/)
  assert.match(issues[1].message, /Check shell: .*Expected a complete/)
})

test('invalid submissions receive corrections within one planner invocation', async (t) => {
  const f = await fixture(t, [
    malformedPlan(),
    JSON.stringify(validPlan()) + ']}',
    JSON.stringify(validPlan()),
  ])
  await f.services.prepareVerification(f.state)
  assert.equal(f.prompts.length, 1)
  for (const prompt of f.prompts) assert.match(prompt, /add_obligation/)
  const events = await loadEpicEvents(f.state)
  const planning = events.filter((event) =>
    event.type.startsWith('acceptance_plan_')
  )
  assert.equal(new Set(planning.map((event) => event.payload.batchId)).size, 1)
  assert.equal(
    events.filter((event) => event.type === 'acceptance_plan_attempt_rejected')
      .length,
    2
  )
  assert.deepEqual((await f.store.read()).invocations, [])
})

test('exhaustion pauses before implementation; explicit resume starts a fresh batch', async (t) => {
  const f = await fixture(t, [
    malformedPlan(),
    malformedPlan(),
    malformedPlan(),
    malformedPlan(),
    malformedPlan().replace('#game-container', '#latest-draft'),
    JSON.stringify(validPlan()),
  ])
  f.actor.send({ type: 'TASK.APPROVE' })
  await waitFor(
    f.actor,
    (snapshot) => snapshot.matches('acceptancePlanningFailed'),
    { timeout: 2_000 }
  )
  const failed = f.actor.getSnapshot()
  assert.equal(f.prompts.length, 1)
  assert.deepEqual(f.work, { implement: 0, verify: 0, finalize: 0 })
  assert.equal(failed.context.domain.taskApproved, true)
  assert.equal(failed.context.domain.implementationAttempt, 0)
  assert.equal(failed.context.domain.lastVerificationReportPath, undefined)
  assert.equal(failed.context.domain.verificationReadiness, undefined)
  assert.match(failed.context.failureReason ?? '', /after 5 attempt/)
  assert.equal(failed.can({ type: 'TASK.APPROVE' }), false)
  assert.equal(
    failed.can({ type: 'TASK.DECIDE', request: { kind: 'approve' } }),
    false
  )
  const record = await f.store.read()
  assert.deepEqual(record.invocations, [])
  assert.deepEqual(record.cycles, [])
  assert.equal(record.report, undefined)
  assert.equal(record.deadline, undefined)
  const draft = record.pendingCorrection
  assert.ok(draft)
  assert.deepEqual(
    draft.args,
    JSON.parse(malformedPlan().replace('#game-container', '#latest-draft'))
  )
  assert.ok(draft.issues.length)
  const approvedAt = failed.context.domain.taskApprovedAt
  f.actor.send({ type: 'EPIC.RESUME' })
  await waitFor(f.actor, (snapshot) => snapshot.matches('awaitingReview'), {
    timeout: 2_000,
  })
  assert.deepEqual(JSON.parse(f.prompts[1].split('\n').at(-1) ?? ''), {
    obligations: [],
    issues: draft.issues,
  })
  assert.equal((await f.store.read()).pendingCorrection, undefined)
  assert.deepEqual(f.work, { implement: 1, verify: 1, finalize: 0 })
  assert.equal(f.actor.getSnapshot().context.domain.taskApprovedAt, approvedAt)
  assert.equal(f.actor.getSnapshot().context.failureReason, undefined)
  assert.equal(f.actor.getSnapshot().context.domain.failureReason, undefined)
  const started = (await loadEpicEvents(f.state)).filter(
    (event) => event.type === 'acceptance_plan_attempt_started'
  )
  assert.equal(new Set(started.map((event) => event.payload.batchId)).size, 2)
  assert.deepEqual(
    started.map((event) => event.payload.attempt),
    [1, 2, 3, 4, 5, 1]
  )
})

test('zero planning repairs allows exactly one call independently of infrastructure allowance', async (t) => {
  const f = await fixture(t, [malformedPlan()])
  f.state.maxAcceptancePlanRepairs = 0
  f.state.maxTaskInfrastructureRetries = 0
  await assert.rejects(f.services.prepareVerification(f.state), (error) => {
    assert.ok(error instanceof AcceptancePlanningError)
    assert.equal(error.attempts, 1)
    assert.equal(error.category, 'invalid_output')
    return true
  })
  assert.equal(f.prompts.length, 1)
  assert.deepEqual((await f.store.read()).invocations, [])
})

const proseOnly = { output: JSON.stringify(validPlan()) }

test('review history follows only the last reviewed candidate across retries and local corrections', async (t) => {
  const current = JSON.stringify(validPlan())
  const first = current.replace('#game-container', '#footer')
  const second = current.replace('#game-container', '#page-footer')
  const f = await fixture(t, [
    first,
    proseOnly,
    malformedPlan(),
    second,
    current,
  ])
  f.reviews.push(rejection, unresolved, resolved)
  await f.services.prepareVerification(f.state)

  const reviews = f.reviewPrompts.map((prompt) =>
    JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
  )
  assert.deepEqual(
    reviews.map((r) => r.revision),
    [1, 2, 3]
  )
  assert.equal(reviews[0].previous, undefined)
  assert.deepEqual(reviews[1].previous, {
    plan: JSON.parse(first),
    review: {
      ...rejection.submission.value,
      findings: [{ ...rejection.submission.value.findings[0], id: 'F1.1' }],
    },
  })
  assert.deepEqual(reviews[2].previous, {
    plan: JSON.parse(second),
    review: unresolved.submission.value,
  })
  assert.deepEqual(reviews[2].plan, validPlan())
  assert.doesNotMatch(f.reviewPrompts[2], /#footer/)
})

test('partial edits survive an omitted submission without spending a repair', async (t) => {
  const draft = {
    ...validPlan(),
    fileHints: { new: ['page.html'] },
    obligations: [],
  }
  const f = await fixture(t, [
    { acceptancePlan: { draft, submissions: [], exhausted: false } },
    JSON.stringify(validPlan()),
  ])
  await f.services.prepareVerification(f.state)
  assert.deepEqual(f.contexts[1].draft, draft)
  assert.match(f.prompts[1], /page.html/)
  assert.deepEqual(f.allowances, [5, 5])
  assert.equal((await f.store.read()).pendingCorrection, undefined)
})

test('missing submission retries with feedback and preserves the full repair allowance', async (t) => {
  const f = await fixture(t, [
    proseOnly,
    ...Array<string>(4).fill(malformedPlan()),
    JSON.stringify(validPlan()),
  ])
  await f.services.prepareVerification(f.state)
  assert.equal(f.prompts.length, 2)
  assert.match(
    f.prompts[1],
    /previous session ended without calling submit_acceptance_plan/
  )
  assert.deepEqual((await f.store.read()).plan, validPlan())
  const events = await loadEpicEvents(f.state)
  const sessions = events.filter((e) =>
    ['acceptance_plan_batch_started', 'acceptance_plan_retry_started'].includes(
      e.type
    )
  )
  assert.deepEqual(
    sessions.map((e) => e.payload.retry),
    [0, 1]
  )
  assert.equal(sessions[0].payload.batchId, sessions[1].payload.batchId)
  assert.notEqual(
    sessions[0].payload.invocationId,
    sessions[1].payload.invocationId
  )
  assert.equal(
    events.some((e) => e.type === 'acceptance_plan_failed'),
    false
  )
})

test('three empty sessions pause planning and resume resets the retry allowance', async (t) => {
  const f = await fixture(t, [
    proseOnly,
    proseOnly,
    proseOnly,
    proseOnly,
    proseOnly,
    JSON.stringify(validPlan()),
  ])
  f.actor.send({ type: 'TASK.APPROVE' })
  await waitFor(f.actor, (s) => s.matches('acceptancePlanningFailed'), {
    timeout: 2000,
  })
  assert.equal(f.prompts.length, 3)
  assert.match(
    f.actor.getSnapshot().context.failureReason ?? '',
    /Used 2 of 2 automatic retries/
  )
  assert.deepEqual(f.work, { implement: 0, verify: 0, finalize: 0 })
  const approvedAt = f.actor.getSnapshot().context.domain.taskApprovedAt
  f.actor.send({ type: 'EPIC.RESUME' })
  await waitFor(f.actor, (s) => s.matches('awaitingReview'), { timeout: 2000 })
  assert.equal(f.prompts.length, 6)
  assert.equal(f.prompts[3], f.prompts[0])
  assert.equal(f.actor.getSnapshot().context.domain.taskApprovedAt, approvedAt)
  assert.deepEqual(f.work, { implement: 1, verify: 1, finalize: 0 })
})

test('protocol errors with zero submissions pause immediately', async (t) => {
  const f = await fixture(t, [
    {
      acceptancePlan: {
        submissions: [],
        exhausted: false,
        protocolError: 'Incomplete call',
      },
    },
  ])
  await assert.rejects(
    f.services.prepareVerification(f.state),
    /Incomplete call/
  )
  assert.equal(f.prompts.length, 1)
})

test('zero retries pauses on prose-only JSON without consuming submission repairs', async (t) => {
  const f = await fixture(t, [proseOnly])
  f.configuration.maxAcceptancePlanRetries = 0
  await assert.rejects(f.services.prepareVerification(f.state), (error) => {
    assert.ok(error instanceof AcceptancePlanningError)
    assert.equal(error.category, 'invalid_output')
    assert.equal(error.attempts, 0)
    assert.match(error.message, /No successful submit_acceptance_plan/)
    return true
  })
  const record = await f.store.read()
  assert.equal(record.plan, undefined)
  assert.deepEqual(record.plans, [])
  const failure = (await loadEpicEvents(f.state)).find(
    (event) => event.type === 'acceptance_plan_failed'
  )
  assert.equal(failure?.payload.exhausted, false)
})

for (const response of [
  new Error('Agent timed out'),
  { exitCode: 1, failureReason: 'Provider unavailable' },
]) {
  test('invocation failures pause immediately without spending planning repairs', async (t) => {
    const f = await fixture(t, [response])
    f.actor.send({ type: 'TASK.APPROVE' })
    await waitFor(
      f.actor,
      (snapshot) => snapshot.matches('acceptancePlanningFailed'),
      { timeout: 2_000 }
    )
    assert.equal(f.prompts.length, 1)
    assert.deepEqual(f.work, { implement: 0, verify: 0, finalize: 0 })
    const failed = (await loadEpicEvents(f.state)).find(
      (event) => event.type === 'acceptance_plan_failed'
    )
    assert.equal(failed?.payload.category, 'invocation')
    assert.equal(failed?.payload.exhausted, false)
  })
}

test('storage and persisted-criteria errors are not retried', async (t) => {
  const f = await fixture(t, [JSON.stringify(validPlan())])
  await f.store.initialize(f.state)
  const deps: AcceptancePlanningDependencies = {
    clock,
    review: async () => approval,
    repairLimit: 2,
    retryLimit: 2,
    initialize: () => f.store.read(),
    write: (record) => f.store.write(record),
    run: async () => {
      throw new Error('Unexpected invocation')
    },
    persistPlan: (plan) =>
      persistImmutableJsonArtifact(f.state, 'reviews/plan.json', plan),
    event: (type, timestamp, payload) =>
      appendEvent(f.state, 'planning_acceptance', timestamp, type, payload),
  }
  const task = f.state.tasks?.[0]
  assert.ok(task)
  const changed: EpicDomainState = {
    ...f.state,
    tasks: [{ ...task, acceptanceCriteria: ['Changed meaning'] }],
  }
  await assert.rejects(
    prepareAcceptancePlan(changed, deps),
    (error) =>
      error instanceof AcceptancePlanningError &&
      error.category === 'criteria' &&
      error.attempts === 0
  )
  await assert.rejects(
    prepareAcceptancePlan(f.state, {
      ...deps,
      initialize: async () => {
        throw new Error('Invalid ledger')
      },
    }),
    (error) =>
      error instanceof AcceptancePlanningError &&
      error.category === 'storage' &&
      error.attempts === 0
  )
  let calls = 0
  await assert.rejects(
    prepareAcceptancePlan(f.state, {
      ...deps,
      run: async () => {
        calls++
        return {
          role: 'verification-planner',
          exitCode: 0,
          output: '',
          acceptancePlan: {
            submissions: [{ callId: 'call', issues: [], accepted: true }],
            plan: validPlan(),
            exhausted: false,
          },
          stderr: '',
          stdoutLogPath: 'verification-planner.log',
        }
      },
      persistPlan: async () => {
        throw new Error('Disk full')
      },
    }),
    (error) =>
      error instanceof AcceptancePlanningError &&
      error.category === 'storage' &&
      error.attempts === 1
  )
  assert.equal(calls, 1)
})

test('replanning failure resumes to verification without repeating implementation', async (t) => {
  const f = await fixture(t, [
    JSON.stringify(validPlan()),
    malformedPlan(),
    malformedPlan(),
    malformedPlan(),
    malformedPlan(),
    malformedPlan(),
    JSON.stringify({ ...validPlan(), version: 2 }),
  ])
  f.services.taskDecision = async (state) => {
    const record = await f.store.read()
    delete record.plan
    await f.store.write(record)
    return {
      ...state,
      lastVerificationReportPath: undefined,
      verificationReadiness: undefined,
    }
  }
  f.actor.send({ type: 'TASK.APPROVE' })
  await waitFor(f.actor, (snapshot) => snapshot.matches('awaitingReview'), {
    timeout: 2_000,
  })
  f.actor.send({
    type: 'TASK.DECIDE',
    request: {
      kind: 'revise_criteria',
      criteria: [criteria[0].text],
      identity: 'revision',
      reportId: 'report',
      reason: 'Clarify criteria',
    },
  })
  await waitFor(
    f.actor,
    (snapshot) => snapshot.matches('acceptanceReplanningFailed'),
    { timeout: 2_000 }
  )
  assert.deepEqual(f.work, { implement: 1, verify: 1, finalize: 0 })
  f.actor.send({ type: 'EPIC.RESUME' })
  await waitFor(f.actor, (snapshot) => snapshot.matches('awaitingReview'), {
    timeout: 2_000,
  })
  assert.deepEqual(f.work, { implement: 1, verify: 2, finalize: 0 })
})

for (const failedState of [
  'acceptancePlanningFailed',
  'acceptanceReplanningFailed',
]) {
  test(`dashboard and command guidance describe ${failedState} without presenting review actions`, async (t) => {
    const f = await fixture(t, [])
    const state = {
      ...f.state,
      failureReason:
        'Acceptance planning failed after 3 attempt(s): invalid JSON',
    }
    const boundary = projectActorSystemSnapshot({
      value: 'taskExecution',
      children: {
        'task-execution': {
          snapshot: {
            value: failedState,
            context: {
              domain: state,
              failureReason: state.failureReason,
              repairs: { fast: 0, full: 0, semantic: 0 },
            },
          },
        },
      },
    })
    assert.equal(boundary.stage, 'acceptance_planning_failed')
    assert.equal(boundary.wait, 'awaiting-human')
    assert.equal(boundary.pendingHumanAction, 'retry_acceptance_planning')
    const dashboard = projectDashboardState({
      domain: state,
      metadata: f.metadata,
      boundary,
      events: [
        {
          id: 'old-report',
          epicId: state.epicId,
          timestamp: clock.now(),
          type: 'task_review_completed',
          stage: 'finalizing_report',
          payload: { taskId: 'task-1', criteriaCompleted: 2, criteriaTotal: 2 },
        },
      ],
      agentProfiles: [],
      now: clock.now(),
    })
    assert.equal(
      dashboard.currentTask?.criteria.passed,
      0,
      'Planning failure must not show stale criterion results'
    )
    if (failedState === 'acceptancePlanningFailed')
      assert.equal(dashboard.currentTask?.attempt.current, 0)
    assert.match(
      dashboard.actionRequired?.title ?? '',
      failedState === 'acceptanceReplanningFailed'
        ? /verification is paused/
        : /implementation has not started/
    )
    assert.match(dashboard.actionRequired?.message ?? '', /3 attempt/)
    assert.deepEqual(
      dashboard.actionRequired?.actions.map((action) => action.id),
      ['epic-resume']
    )
    assert.equal(dashboard.currentTask?.status, 'failed')
    assert.match(
      formatEscalationMessage({ domain: state, boundary }) ?? '',
      /epic-resume/
    )
  })
}

for (const planningState of [
  'planningAcceptance',
  'replanningAcceptance',
  'acceptancePlanningFailed',
  'acceptanceReplanningFailed',
]) {
  test(`reopening ${planningState} preserves planning recovery and creates no acceptance report`, async (t) => {
    const f = await fixture(t, [])
    const childSnapshot = {
      ...f.actor.getPersistedSnapshot(),
      value: planningState,
    }
    const parent = createActor(createEpicMachine(f.services), {
      input: { state: f.state },
    })
    const snapshot = {
      ...parent.getPersistedSnapshot(),
      value: 'taskExecution',
      children: {
        'task-execution': {
          src: 'task',
          snapshot: childSnapshot,
          syncSnapshot: false,
        },
      },
    }
    const record = await f.store.initialize(f.state)
    if (planningState === 'planningAcceptance') {
      record.plan = validPlan()
      record.plans.push({
        plan: validPlan(),
        artifact: await persistImmutableJsonArtifact(
          f.state,
          'reviews/saved-plan.json',
          validPlan()
        ),
      })
      await f.store.write(record)
    }
    await appendEvent(
      f.state,
      'planning_acceptance',
      clock.now(),
      'acceptance_plan_attempt_started',
      {
        taskId: 'task-1',
        batchId: 'interrupted-batch',
        attempt: 2,
        invocationId: 'invocation',
      }
    )
    const runtime = await createEpicRuntime(
      f.state,
      f.metadata,
      ctx,
      clock,
      timer,
      f.configuration,
      snapshot
    )
    t.after(() => runtime.stop())
    assert.equal(runtime.boundary().stage, 'acceptance_planning_failed')
    const expectedState =
      planningState.includes('Replanning') ||
      planningState === 'replanningAcceptance'
        ? 'acceptanceReplanningFailed'
        : 'acceptancePlanningFailed'
    assert.equal(runtime.boundary().task?.state, expectedState)
    assert.deepEqual((await f.store.read()).cycles, [])
    assert.equal((await f.store.read()).report, undefined)
    assert.equal(runtime.domain().verificationReadiness, undefined)
    assert.deepEqual(f.work, { implement: 0, verify: 0, finalize: 0 })
    const recovered = await createEpicRuntime(
      runtime.domain(),
      f.metadata,
      ctx,
      clock,
      timer,
      f.configuration,
      runtime.persistedSnapshot()
    )
    t.after(() => recovered.stop())
    assert.equal(recovered.boundary().task?.state, expectedState)
    assert.throws(
      () => recovered.dispatchAndSettle({ type: 'TASK.APPROVE' }, undefined),
      /not available in stage acceptance_planning_failed/
    )
    assert.throws(
      () =>
        recovered.dispatchAndSettle(
          { type: 'TASK.DECIDE', request: { kind: 'approve' } },
          undefined
        ),
      /not available in stage acceptance_planning_failed/
    )
    const failures = (await loadEpicEvents(f.state)).filter(
      (event) => event.type === 'acceptance_plan_failed'
    )
    assert.equal(failures.length, planningState.endsWith('Failed') ? 0 : 1)
    if (planningState === 'planningAcceptance') {
      const before = (await loadEpicEvents(f.state)).length
      await f.services.prepareVerification(runtime.domain())
      assert.equal((await loadEpicEvents(f.state)).length, before)
      assert.equal(f.prompts.length, 0, 'A saved valid plan must be reused')
    }
    const restored = recovered.persistedSnapshot() as unknown as {
      children: {
        'task-execution': {
          snapshot: SnapshotFrom<ReturnType<typeof createTaskExecutionMachine>>
        }
      }
    }
    f.responses.push(JSON.stringify(validPlan()))
    const resumed = createActor(createTaskExecutionMachine(f.services), {
      input: { domain: recovered.domain() },
      snapshot: restored.children['task-execution'].snapshot,
    }).start()
    t.after(() => resumed.stop())
    resumed.send({ type: 'EPIC.RESUME' })
    await waitFor(resumed, (snapshot) => snapshot.matches('awaitingReview'), {
      timeout: 2_000,
    })
    assert.equal(
      f.work.implement,
      expectedState === 'acceptancePlanningFailed' ? 1 : 0
    )
    assert.equal(f.work.verify, 1)
    assert.equal(f.work.finalize, 0)
    assert.equal(
      f.prompts.length,
      planningState === 'planningAcceptance' ? 0 : 1
    )
    assert.equal(resumed.getSnapshot().context.domain.failureReason, undefined)
  })
}

test('old 7/12 runs fail with an incompatibility diagnosis and no migration', async (t) => {
  const f = await fixture(t, [])
  assert.throws(
    () =>
      parsePersistedEpicEnvelope({
        schemaVersion: 7,
        machineVersion: 12,
        ...f.metadata,
        snapshot: {},
      }),
    /found schema\/machine version 7\/12.*Required schema\/machine version 14\/15; no compatibility migration was applied/
  )
})

test('planning retry configuration accepts zero and rejects invalid limits', async (t) => {
  const f = await fixture(t, [])
  const file = path.join(f.root, '.pi', 'epic.config.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ maxAcceptancePlanRetries: 0 }))
  assert.equal(
    (await resolveEpicConfiguration(f.root)).maxAcceptancePlanRetries,
    0
  )
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '2', null]) {
    await fs.writeFile(
      file,
      JSON.stringify({ maxAcceptancePlanRetries: value })
    )
    await assert.rejects(
      resolveEpicConfiguration(f.root),
      /maxAcceptancePlanRetries/
    )
  }
})

test('planning repair configuration defaults to four and accepts zero, rejecting invalid limits', async (t) => {
  const f = await fixture(t, [])
  assert.equal(f.configuration.maxAcceptancePlanRepairs, 4)
  const file = path.join(f.root, '.pi', 'epic.config.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ maxAcceptancePlanRepairs: 0 }))
  assert.equal(
    (await resolveEpicConfiguration(f.root)).maxAcceptancePlanRepairs,
    0
  )
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '2', null]) {
    await fs.writeFile(
      file,
      JSON.stringify({ maxAcceptancePlanRepairs: value })
    )
    await assert.rejects(
      resolveEpicConfiguration(f.root),
      /maxAcceptancePlanRepairs/
    )
  }
})

test('previous checklist-free schema 8/machine 13 is explicitly incompatible', async (t) => {
  const f = await fixture(t, [])
  const old = {
    schemaVersion: 8,
    machineVersion: 13,
    ...f.metadata,
    snapshot: {},
  }
  assert.throws(
    () => parsePersistedEpicEnvelope(old),
    /found schema\/machine version 8\/13.*Required schema\/machine version 14\/15; no compatibility migration was applied/
  )
})
