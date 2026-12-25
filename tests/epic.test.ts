import { draftPlan } from './plan-fixture.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createActor } from 'xstate'
import {
  createEpicMachine,
  EPIC_MACHINE_VERSION,
  EPIC_SCHEMA_VERSION,
  validateTaskExecutionResult,
} from '../pi/extensions/epic/machines/epic-machine.ts'
import { createTaskExecutionMachine } from '../pi/extensions/epic/machines/task-execution-machine.ts'
import { projectActorSystemSnapshot } from '../pi/extensions/epic/machines/actor-system-projection.ts'
import {
  appendEvent,
  loadActiveEpic,
  ensureNoActiveEpic,
  saveState,
} from '../pi/extensions/epic/persistence.ts'
import { EpicRuntime } from '../pi/extensions/epic/runtime.ts'
import type {
  EpicDomainState,
} from '../pi/extensions/epic/types.ts'
import type { EpicServices } from '../pi/extensions/epic/services.ts'

function domain(root = '/repo'): EpicDomainState {
  return {
    epicId: 'run-1',
    epic: 'Refactor epic',
    repositoryRoot: root,
    scoutRound: 0,
    maxScoutRounds: 3,
    planPath: path.join(root, '.pi', 'epics', 'runs', 'run-1', 'plan.md'),
    planRevision: 0,
    planApproved: true,
    currentTaskIndex: 0,
    taskApproved: false,
    implementationAttempt: 0,
    maxRepairsPerItem: 1,
    maxAcceptancePlanRepairs: 2,
    maxTaskInfrastructureRetries: 1,
    taskVerificationTimeoutMs: 1,
  }
}
const timer = { setTimeout, clearTimeout }
function task(id: string) {
  return {
    id,
    title: id,
    objective: id,
    files: { context: [], expectedChanges: [] },
    implementation: [],
    acceptanceCriteria: [],
    verification: [],
    manualReviewSteps: [],
    risks: [],
    requiredChecks: [],
    deferredChecks: [],
    reason: '',
  }
}

function services(): EpicServices {
  const passthrough = async (state: EpicDomainState) => state
  return {
    ctx: {} as never,
    now: () => '2026-01-01T00:00:00.000Z',
    notify: () => undefined,
    scout: async (state) => ({
      state,
      report: {
        epicSummary: '',
        relevantFiles: [],
        codeExcerpts: [],
        callPaths: [],
        dataFlow: [],
        existingPatterns: [],
        tests: [],
        verificationCommands: [],
        architectureConstraints: [],
        risks: [],
        uncertainties: [],
      },
    }),
    plan: async (state) => ({
      state,
      result: { status: 'ready', plan: draftPlan },
    }),
    approvePlan: passthrough,
    reviewPlan: async (state) => ({ state, revised: false }),
    decompose: passthrough,
    checkpointPlan: passthrough,
    prepareVerification: passthrough,
    verifyTask: async state => ({ ...state, verificationReadiness: 'verified' }),
    finalizeTask: passthrough,
    taskDecision: passthrough,
    implement: passthrough,
    serve: (_state, callbacks) => {
      callbacks.ready({
        command: 'true',
        args: [],
        url: 'http://127.0.0.1/',
        stdoutPreview: '',
        stderrPreview: '',
        outputTruncated: false,
      })
      return () => undefined
    },
    browserSmoke: async (state, server) => ({
      state,
      result: {
        passed: true,
        url: server.url,
        readySelector: 'body',
        durationMs: 1,
        findings: [],
        server,
      },
    }),
    checks: async (state, suite) => ({
      state,
      result: {
        suite,
        passed: true,
        checks: [],
        introducedFindings: [],
        preExistingFindings: [],
        deferredChecks: [],
      },
    }),
    review: async (state) => ({
      state,
      result: {
        passed: true,
        summary: '',
        acceptanceCriteria: [],
        reconciliation: [],
        findings: [],
      },
    }),
    reviseTask: passthrough,
    checkpointTask: passthrough,
    recordRecovery: passthrough,
    resumeRecovery: passthrough,
  }
}

async function nextTurn(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))
}

test('projection exhaustively derives parent and configured human boundaries', () => {
  assert.deepEqual(projectActorSystemSnapshot({ value: 'idle' }), {
    stage: 'idle',
    wait: 'active',
  })
  assert.deepEqual(
    projectActorSystemSnapshot({ value: { planning: 'awaitingReview' } }),
    {
      stage: 'awaiting_plan_review',
      wait: 'awaiting-human',
      pendingHumanAction: 'approve_plan',
    }
  )
  assert.deepEqual(
    projectActorSystemSnapshot({ value: { planning: 'awaitingApproval' } }),
    {
      stage: 'awaiting_plan_approval',
      wait: 'awaiting-human',
      pendingHumanAction: 'approve_plan',
    }
  )
  assert.deepEqual(
    projectActorSystemSnapshot({ value: { terminal: 'completed' } }),
    { stage: 'completed', wait: 'terminal' }
  )
})

test('parent operational failures wait for an explicit resume and retry the failed operation', async () => {
  let attempts = 0
  const base = services()
  const actor = createActor(
    createEpicMachine({
      ...base,
      scout: async (state) => {
        attempts += 1
        if (attempts === 1) throw new Error('provider temporarily unavailable')
        return base.scout(state)
      },
      recordRecovery: async (state) => ({
        ...state,
        failureReason: 'provider temporarily unavailable',
      }),
      resumeRecovery: async (state) => ({
        ...state,
        failureReason: undefined,
      }),
    }),
    { input: { state: domain() } }
  )
  actor.start()
  actor.send({ type: 'EPIC.START' })
  assert.deepEqual(actor.getSnapshot().value, { planning: 'scouting' })
  await nextTurn()
  await nextTurn()
  assert.deepEqual(actor.getSnapshot().value, {
    recovering: 'awaitingResume',
  })
  assert.equal(
    projectActorSystemSnapshot(actor.getSnapshot()).pendingHumanAction,
    'resume_recovery'
  )
  actor.send({ type: 'EPIC.RESUME' })
  await nextTurn()
  await nextTurn()
  assert.equal(attempts, 2)
  assert.deepEqual(actor.getSnapshot().value, { planning: 'awaitingReview' })
  actor.stop()
})

test('projection characterizes every configured parent and task state', () => {
  const parents: [unknown, string][] = [
    ['decomposingTasks', 'decomposing_tasks'],
    ['escalating', 'escalating'],
    ['finalVerification', 'final_verification'],
    [{ planning: 'scouting' }, 'scouting'],
    [{ planning: 'generating' }, 'planning'],
    [{ planning: 'revising' }, 'revising_plan'],
    [{ planning: 'approving' }, 'planning'],
    ['checkpointingPlan', 'checkpointing_plan'],
    [{ terminal: 'failed' }, 'failed'],
  ]
  for (const [value, stage] of parents)
    assert.equal(projectActorSystemSnapshot({ value }).stage, stage)
  const children: [string, string][] = [
    ['awaitingApproval', 'awaiting_task_approval'],
    ['revisingTask', 'revising_task'],
    ['implementing', 'implementing'],
    ['fastChecks', 'running_fast_checks'],
    ['repairingFast', 'repairing_fast_checks'],
    ['repairingFastInvoke', 'repairing_fast_checks'],
    ['fullChecks', 'running_full_checks'],
    ['repairingFull', 'repairing_full_checks'],
    ['repairingFullInvoke', 'repairing_full_checks'],
    ['reviewing', 'reviewing'],
    ['repairingReview', 'repairing_review'],
    ['repairingReviewInvoke', 'repairing_review'],
    ['awaitingReview', 'awaiting_task_review'],
    ['escalating', 'escalating'],
    ['done', 'final_verification'],
    ['failed', 'failed'],
  ]
  for (const [value, stage] of children) {
    const view = projectActorSystemSnapshot({
      value: 'taskExecution',
      children: {
        'task-execution': {
          snapshot: {
            value,
            context: {
              repairs: { fast: 0, full: 0, semantic: 0 },
              ...(value === 'escalating'
                ? { domain: { failureReason: 'task actor failed.' } }
                : {}),
            },
          },
        },
      },
    })
    assert.equal(view.stage, stage)
  }
  const browserView = projectActorSystemSnapshot({
    value: 'taskExecution',
    children: {
      'task-execution': {
        snapshot: {
          value: { browserVerification: 'startingDevServer' },
          context: {
            repairs: { fast: 0, full: 0, semantic: 0 },
            domain: domain(),
          },
        },
      },
    },
  })
  assert.equal(browserView.stage, 'starting_dev_server')
})

test('child escalation projects its failure diagnostics', () => {
  assert.deepEqual(
    projectActorSystemSnapshot({
      value: 'taskExecution',
      children: {
        'task-execution': {
          snapshot: {
            value: 'escalating',
            context: {
              domain: {
                failureReason: 'semantic review repair limit exhausted.',
              },
              repairs: { fast: 0, full: 0, semantic: 2 },
            },
          },
        },
      },
    }),
    {
      stage: 'escalating',
      wait: 'awaiting-human',
      pendingHumanAction: 'resolve_escalation',
      task: {
        state: 'escalating',
        repairs: { fast: 0, full: 0, semantic: 2 },
      },
      failureDiagnostics: {
        reason: 'semantic review repair limit exhausted.',
        repairs: { fast: 0, full: 0, semantic: 2 },
      },
    }
  )
})

test('projection uses the persisted child snapshot and rejects malformed child state', () => {
  const snapshot = {
    value: 'taskExecution',
    children: {
      'task-execution': {
        snapshot: {
          value: 'awaitingReview',
          context: { repairs: { fast: 1, full: 0, semantic: 2 } },
        },
      },
    },
  }
  assert.deepEqual(projectActorSystemSnapshot(snapshot), {
    stage: 'awaiting_task_review',
    wait: 'awaiting-human',
    pendingHumanAction: 'review_task',
    task: {
      state: 'awaitingReview',
      repairs: { fast: 1, full: 0, semantic: 2 },
    },
  })
  assert.throws(
    () => projectActorSystemSnapshot({ value: 'taskExecution', children: {} }),
    /task-execution/
  )
  assert.throws(
    () =>
      projectActorSystemSnapshot({
        value: 'idle',
        children: {
          'task-execution': { snapshot: { value: 'awaitingApproval' } },
        },
      }),
    /outside taskExecution/
  )
  assert.throws(
    () => projectActorSystemSnapshot({ value: { planning: 'unknown' } }),
    /Unknown planning/
  )
})

test('task actor owns repair attempts and emits a typed completed result', async () => {
  const machine = createTaskExecutionMachine(services())
  const actor = createActor(machine, { input: { domain: domain() } })
  actor.start()
  actor.send({ type: 'TASK.APPROVE' })
  await nextTurn()
  await nextTurn()
  await nextTurn()
  const child = actor.getSnapshot()
  assert.equal(child.value, 'awaitingReview')
  assert.deepEqual(child.context.repairs, { fast: 0, full: 0, semantic: 0 })
  actor.send({ type: 'TASK.APPROVE' })
  await nextTurn()
  assert.equal(actor.getSnapshot().status, 'done')
  const output = actor.getSnapshot().output as {
    kind: string
    domain: EpicDomainState
    repairs: unknown
  }
  assert.equal(output.kind, 'completed')
  assert.equal(output.domain.taskApproved, true)
  assert.deepEqual(output.repairs, { fast: 0, full: 0, semantic: 0 })
  actor.stop()
})

test('verification errors finalize locally and leave task awaiting human review', async () => {
  const mocked = services()
  const calls: string[] = []
  mocked.verifyTask = async () => { calls.push('verify'); throw new Error('browser unavailable') }
  mocked.finalizeTask = async (state, reason) => { calls.push(reason); return { ...state, verificationReadiness: 'needs_manual_confirmation' } }
  const actor = createActor(createTaskExecutionMachine(mocked), { input: { domain: domain() } }).start()
  actor.send({ type: 'TASK.APPROVE' })
  await nextTurn()
  assert.equal(actor.getSnapshot().value, 'awaitingReview')
  assert.deepEqual(calls, ['verify', 'browser unavailable'])
  assert.equal(actor.getSnapshot().can({ type: 'TASK.APPROVE' }), true)
  actor.stop()
})

test('ordinary resume verifies without invoking implementation and repair needs an explicit grant', async () => {
  const mocked = services()
  let implementations = 0
  let verifications = 0
  mocked.implement = async state => { implementations++; return state }
  mocked.verifyTask = async state => { verifications++; return { ...state, verificationReadiness: 'issues_remaining' } }
  const actor = createActor(createTaskExecutionMachine(mocked), { input: { domain: domain() } }).start()
  actor.send({ type: 'TASK.APPROVE' }); await nextTurn()
  actor.send({ type: 'TASK.REVIEW' }); await nextTurn()
  assert.equal(implementations, 1)
  actor.send({ type: 'EPIC.RESUME' }); await nextTurn()
  assert.equal(implementations, 1)
  assert.equal(verifications, 2)
  actor.stop()
})

test('task decisions are validated before completing the actor', async () => {
  const mocked = services()
  mocked.taskDecision = async () => { throw new Error('stale revision') }
  const actor = createActor(createTaskExecutionMachine(mocked), { input: { domain: domain() } }).start()
  actor.send({ type: 'TASK.APPROVE' }); await nextTurn()
  actor.send({ type: 'TASK.DECIDE', request: { kind: 'approve' } }); await nextTurn()
  assert.equal(actor.getSnapshot().value, 'awaitingReview')
  assert.equal(actor.getSnapshot().context.failureReason, 'stale revision')
  actor.stop()
})

test('workflow time extension returns to the verification and repair runner', async () => {
  const mocked = services()
  let implementations = 0
  let verifications = 0
  mocked.implement = async state => { implementations++; return state }
  mocked.verifyTask = async state => { verifications++; return state }
  mocked.taskDecision = async (state, request) => {
    assert.equal(request.kind, 'verify')
    return state
  }
  const actor = createActor(createTaskExecutionMachine(mocked), { input: { domain: domain() } }).start()
  actor.send({ type: 'TASK.APPROVE' }); await nextTurn()
  actor.send({ type: 'TASK.DECIDE', request: { kind: 'verify', identity: 'candidate',
    reportId: 'report', timeMs: 900_000, reason: 'Continue the workflow.' } }); await nextTurn()
  assert.equal(implementations, 1)
  assert.equal(verifications, 2)
  assert.equal(actor.getSnapshot().value, 'awaitingReview')
  actor.stop()
})

test('manual-review approval delegates to the decision service despite incomplete automated evidence', async () => {
  const mocked = services()
  mocked.verifyTask = async state => ({ ...state, verificationReadiness: 'needs_manual_confirmation' })
  let approvals = 0
  mocked.taskDecision = async (state, request) => {
    assert.equal(request.kind, 'approve')
    assert.equal(state.verificationReadiness, 'needs_manual_confirmation')
    approvals++
    return { ...state, taskApproved: true }
  }
  const actor = createActor(createTaskExecutionMachine(mocked), { input: { domain: domain() } }).start()
  actor.send({ type: 'TASK.APPROVE' }); await nextTurn()
  assert.equal(actor.getSnapshot().value, 'awaitingReview')
  actor.send({ type: 'TASK.APPROVE' }); await nextTurn()
  assert.equal(actor.getSnapshot().status, 'done')
  assert.equal(approvals, 1)
  actor.stop()
})

test('parent transitions through the real child actor without copying child context', async () => {
  const machine = createEpicMachine(services())
  const actor = createActor(machine, { input: { state: domain() } })
  actor.start()
  actor.send({ type: 'EPIC.START' })
  await nextTurn()
  await nextTurn()
  await nextTurn()
  assert.equal(
    projectActorSystemSnapshot(actor.getSnapshot()).stage,
    'awaiting_plan_review'
  )
  assert.equal('fastRepairAttempt' in actor.getSnapshot().context.state, false)
  actor.stop()
})

test('dispatch acknowledges the processing actor before settling a human boundary', async () => {
  const state = domain()
  const machine = createEpicMachine(services())
  const actor = createActor(machine, { input: { state } })
  const runtime = new EpicRuntime(
    actor as never,
    state,
    {
      epicId: state.epicId,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    timer
  )
  actor.start()
  const started = await runtime.dispatchAndSettle({ type: 'EPIC.START' }, 1_000)
  assert.equal(started.stage, 'awaiting_plan_review')
  const reviewed = await runtime.dispatchAndSettle(
    { type: 'PLAN.REVIEW' },
    1_000
  )
  assert.equal(reviewed.stage, 'awaiting_plan_review')
  const taskApproval = await runtime.dispatchAndSettle(
    { type: 'PLAN.APPROVE' },
    1_000
  )
  assert.equal(taskApproval.stage, 'awaiting_task_approval')
  assert.equal(
    projectActorSystemSnapshot(
      runtime.persistedSnapshot() as unknown as {
        value: unknown
        children?: Record<string, unknown>
      }
    ).task?.state,
    'awaitingApproval'
  )
  assert.throws(
    () => runtime.dispatchAndSettle({ type: 'PLAN.APPROVE' }, 1_000),
    /not available/
  )
  actor.stop()
})

test('a failed plan checkpoint is saved at the recovery boundary and resume retries it', async () => {
  let decompositions = 0
  let checkpoints = 0
  const base = services()
  const state = domain()
  const metadata = {
    epicId: state.epicId,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const machine = createEpicMachine({
    ...base,
    decompose: async (current) => {
      decompositions += 1
      return current
    },
    checkpointPlan: async (current) => {
      checkpoints += 1
      if (checkpoints === 1) throw new Error('Git identity is missing.')
      return current
    },
    recordRecovery: async (current, recovery) => ({
      ...current,
      failureReason: recovery.reason,
    }),
    resumeRecovery: async (current) => ({ ...current, failureReason: undefined }),
  })
  const actor = createActor(machine, { input: { state } })
  const runtime = new EpicRuntime(actor, state, metadata, timer)
  actor.start()
  await runtime.dispatchAndSettle({ type: 'EPIC.START' }, 1_000)
  const paused = await runtime.dispatchAndSettle({ type: 'PLAN.APPROVE' }, 1_000)
  assert.equal(paused.pendingHumanAction, 'resume_recovery')
  assert.equal(paused.recoveryDiagnostics?.operation, 'checkpoint-plan')
  assert.equal(runtime.domain().failureReason, 'Git identity is missing.')
  const saved = runtime.persistedSnapshot()
  actor.stop()

  const restored = createActor(machine, { snapshot: saved, input: { state } })
  const resumedRuntime = new EpicRuntime(restored, state, metadata, timer)
  restored.start()
  const resumed = await resumedRuntime.dispatchAndSettle({ type: 'EPIC.RESUME' }, 1_000)
  assert.equal(resumed.stage, 'awaiting_task_approval')
  assert.equal(resumedRuntime.domain().failureReason, undefined)
  assert.equal(decompositions, 1)
  assert.equal(checkpoints, 2)
  restored.stop()
})

test('sequential tasks advance the parent index exactly once and start fresh child repairs', async () => {
  const state = { ...domain(), tasks: [task('one'), task('two')] }
  const actor = createActor(createEpicMachine(services()), { input: { state } })
  const runtime = new EpicRuntime(
    actor as never,
    state,
    {
      epicId: state.epicId,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    timer
  )
  actor.start()
  await runtime.dispatchAndSettle({ type: 'EPIC.START' }, 1_000)
  await runtime.dispatchAndSettle({ type: 'PLAN.APPROVE' }, 1_000)
  await runtime.dispatchAndSettle({ type: 'TASK.APPROVE' }, 1_000)
  const nextTask = await runtime.dispatchAndSettle(
    { type: 'TASK.APPROVE' },
    1_000
  )
  assert.equal(nextTask.stage, 'awaiting_task_approval')
  assert.equal(runtime.domain().currentTaskIndex, 1)
  assert.deepEqual(nextTask.task?.repairs, { fast: 0, full: 0, semantic: 0 })
  await runtime.dispatchAndSettle({ type: 'TASK.APPROVE' }, 1_000)
  const completed = await runtime.dispatchAndSettle(
    { type: 'TASK.APPROVE' },
    1_000
  )
  assert.equal(completed.stage, 'completed')
  assert.equal(runtime.domain().currentTaskIndex, 1)
  actor.stop()
})

test('real persisted snapshots restore plan and task human boundaries', async () => {
  const state = domain()
  const machine = createEpicMachine(services())
  const actor = createActor(machine, { input: { state } })
  const runtime = new EpicRuntime(
    actor as never,
    state,
    {
      epicId: state.epicId,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    timer
  )
  actor.start()
  await runtime.dispatchAndSettle({ type: 'EPIC.START' }, 1_000)
  for (const stage of ['awaiting_plan_review', 'awaiting_task_approval']) {
    const restored = createActor(machine, {
      snapshot: runtime.persistedSnapshot(),
      input: { state },
    })
    restored.start()
    assert.equal(projectActorSystemSnapshot(restored.getSnapshot()).stage, stage)
    restored.stop()
    if (stage === 'awaiting_plan_review')
      await runtime.dispatchAndSettle({ type: 'PLAN.APPROVE' }, 1_000)
  }
  actor.stop()
})

test('injected timer rejects unsettled dispatches and is cleaned up', async () => {
  let callback: (() => void) | undefined
  let cleared = false
  const controlledTimer = {
    setTimeout: (next: () => void) => {
      callback = next
      return 1 as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeout: () => {
      cleared = true
    },
  }
  const state = domain()
  const actor = createActor(createEpicMachine(services()), { input: { state } })
  const runtime = new EpicRuntime(
    actor as never,
    state,
    {
      epicId: state.epicId,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    controlledTimer
  )
  actor.start()
  const result = runtime.dispatchAndSettle({ type: 'EPIC.RESUME' }, 1)
  callback?.()
  await assert.rejects(result, /did not settle before timeout/)
  assert.equal(cleared, true)
  actor.stop()
})

test('the current epic envelope is persisted and older versions are rejected', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epic-refactor-'))
  const machine = createEpicMachine(services())
  const actor = createActor(machine, { input: { state: domain(root) } })
  actor.start()
  const envelope = {
    schemaVersion: 14 as const,
    machineVersion: 15 as const,
    epicId: 'run-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    snapshot: actor.getPersistedSnapshot(),
  }
  await saveState(domain(root), envelope)
  const stored = JSON.parse(
    await fs.readFile(
      path.join(root, '.pi/epics/runs/run-1/state.json'),
      'utf8'
    )
  ) as Record<string, unknown>
  assert.deepEqual(Object.keys(stored).sort(), [
    'createdAt',
    'epicId',
    'machineVersion',
    'schemaVersion',
    'snapshot',
    'updatedAt',
  ])
  const loaded = await loadActiveEpic(root)
  assert.equal(loaded.schemaVersion, 14)
  assert.equal(loaded.machineVersion, 15)
  assert.equal(loaded.epicId, envelope.epicId)
  const legacy = JSON.stringify({
    ...stored,
    schemaVersion: 13,
    machineVersion: 14,
    snapshot: { value: 'classifying', context: { state: { ...domain(root), epicComplexity: 'complex' } } },
  })
  const stateFile = path.join(root, '.pi/epics/runs/run-1/state.json')
  await fs.writeFile(stateFile, legacy)
  await assert.rejects(loadActiveEpic(root), /found schema\/machine version 13\/14.*Required schema\/machine version 14\/15; no compatibility migration was applied/)
  assert.equal(await fs.readFile(stateFile, 'utf8'), legacy)
  stored.schemaVersion = 5
  stored.machineVersion = 9
  await fs.writeFile(
    path.join(root, '.pi/epics/runs/run-1/state.json'),
    JSON.stringify(stored)
  )
  await assert.rejects(
    loadActiveEpic(root),
    /found schema\/machine version 5\/9.*Required schema\/machine version 14\/15/
  )
  await fs.writeFile(
    path.join(root, '.pi/epics/runs/run-1/state.json'),
    JSON.stringify({ ...envelope, snapshot: { value: 'idle', context: {} } })
  )
  await assert.rejects(loadActiveEpic(root), /invalid domain state/)
  actor.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('journal records use explicitly supplied projected stage and timestamp', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epic-journal-'))
  const current = domain(root)
  const actor = createActor(createEpicMachine(services()), {
    input: { state: current },
  })
  actor.start()
  const envelope = {
    schemaVersion: 14 as const,
    machineVersion: 15 as const,
    epicId: current.epicId,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    snapshot: actor.getPersistedSnapshot(),
  }
  await saveState(current, envelope)
  await appendEvent(current, 'idle', '2026-01-01T00:00:01.000Z', 'test_event', {
    ok: true,
  })
  const [event] = (
    await fs.readFile(
      path.join(root, '.pi/epics/runs/run-1/events.jsonl'),
      'utf8'
    )
  )
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          stage: string
          timestamp: string
          type: string
          payload: unknown
        }
    )
  assert.equal(event?.stage, 'idle')
  assert.equal(event?.timestamp, '2026-01-01T00:00:01.000Z')
  assert.equal(event?.type, 'test_event')
  assert.deepEqual(event?.payload, { ok: true })
  actor.stop()
  await fs.rm(root, { recursive: true, force: true })
})

test('machine version constants require schema 14 and machine version 15', () => {
  assert.equal(EPIC_SCHEMA_VERSION, 14)
  assert.equal(EPIC_MACHINE_VERSION, 15)
})

test('malformed child completion output and reason-less escalation fail explicitly', () => {
  assert.throws(
    () => validateTaskExecutionResult(undefined),
    /without an output/
  )
  assert.throws(
    () =>
      validateTaskExecutionResult({
        kind: 'completed',
        domain: domain(),
        repairs: { fast: -1, full: 0, semantic: 0 },
      }),
    /repair attempts/
  )
  assert.throws(
    () =>
      validateTaskExecutionResult({
        kind: 'escalated',
        domain: domain(),
        repairs: { fast: 0, full: 0, semantic: 0 },
      }),
    /failure reason/
  )
})

test('planner questions trigger focused discovery before human review', async () => {
  const base = services()
  const rounds: string[][] = []
  const actor = createActor(
    createEpicMachine({
      ...base,
      scout: async (state, questions) => {
        rounds.push(questions ?? [])
        return base.scout(state)
      },
      plan: async (state, report) =>
        rounds.length === 1
          ? {
              state,
              result: {
                status: 'needs_more_context',
                questions: [{ question: 'Where?', reason: 'Find owner' }],
              },
            }
          : base.plan(state, report),
    }),
    { input: { state: domain() } }
  )
  actor.start()
  actor.send({ type: 'EPIC.START' })
  await nextTurn()
  await nextTurn()
  assert.deepEqual(rounds, [[], ['Where? (Find owner)']])
  assert.deepEqual(actor.getSnapshot().value, { planning: 'awaitingReview' })
  actor.stop()
})

test('startup checks terminal status without consuming an old ledger', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epic-start-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await ensureNoActiveEpic(root)
  const state = domain(root)
  const save = (value: unknown) => saveState(state, {
    schemaVersion: 14,
    machineVersion: 15,
    epicId: state.epicId,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    snapshot: { value, context: { state } },
  })
  await save('idle')
  await assert.rejects(ensureNoActiveEpic(root), /already active/)
  const file = path.join(root, '.pi/epics/runs/run-1/artifacts/task-1-verification.json')
  const original = JSON.stringify({ formatVersion: 4 })
  await fs.writeFile(file, original)
  await assert.rejects(ensureNoActiveEpic(root), /format: 4; required 5/)
  for (const terminal of ['completed', 'failed']) {
    await save({ terminal })
    await ensureNoActiveEpic(root)
    await assert.rejects(loadActiveEpic(root), /format: 4; required 5/)
    assert.equal(await fs.readFile(file, 'utf8'), original)
  }
})
