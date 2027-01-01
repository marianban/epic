import { draftPlan } from './plan-fixture.ts'
import { registerSubmissionTool } from '../pi/extensions/epic/submission-tools.ts'
import { resolveSubmission } from '../pi/extensions/epic/submission-invocation.ts'
import { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'
import { runSubmissionTool } from './submission-tool-fixture.ts'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { createActor, waitFor } from 'xstate'
import { hashPlan } from '../pi/extensions/epic/plan-review.ts'
import { getTaskDiff } from '../pi/extensions/epic/diff.ts'
import {
  appendEvent,
  loadEpicEvents,
} from '../pi/extensions/epic/persistence.ts'
import { bootstrapEpicGitignore, RecoverableRepositoryError } from '../pi/extensions/epic/git-checkpoints.ts'
import { currentTaskArtifactPath, taskHandoffPath } from '../pi/extensions/epic/artifact-paths.ts'
import {
  createEpicServices,
  type EpicServiceDependencies,
} from '../pi/extensions/epic/services.ts'
import { createTaskExecutionMachine } from '../pi/extensions/epic/machines/task-execution-machine.ts'
import { validateTaskExecutionResult } from '../pi/extensions/epic/machines/epic-machine.ts'
import { VerificationStore, taskVerificationPath } from '../pi/extensions/epic/verification-store.ts'
import type { AgentRunResult } from '../pi/extensions/epic/agents.ts'
import type {
  EpicDomainState,
  EpicTask,
  ResolvedEpicConfiguration,
} from '../pi/extensions/epic/types.ts'

const exec = promisify(execFile)

async function git(root: string, args: string[]): Promise<void> {
  await exec('git', args, { cwd: root })
}

async function gitOutput(root: string, args: string[]): Promise<string> {
  return String((await exec('git', args, { cwd: root })).stdout).trim()
}

function task(): EpicTask {
  return {
    id: 'T1',
    title: 'Create package metadata',
    objective: 'Create package metadata.',
    files: {
      context: [],
      expectedChanges: ['package.json'],
    },
    implementation: [],
    acceptanceCriteria: [],
    verification: [],
    manualReviewSteps: ['Inspect package metadata.'],
    risks: [],
    requiredChecks: [],
    deferredChecks: [],
    reason: '',
  }
}

function configuration(): ResolvedEpicConfiguration {
  return {
    inspector: { enabled: false, port: 8080, autoOpen: false },
    agentTimeoutMs: 10_000,
    commandTimeoutMs: 10_000,
    maxOutputBytes: 20_000,
    maxScoutRounds: 3,
    maxRepairsPerItem: 1,
    maxAcceptancePlanRepairs: 2,
    maxTaskInfrastructureRetries: 1,
    taskVerificationTimeoutMs: 30_000,
    maxAcceptancePlanRetries: 2,
    maxTaskPlanRepairs: 2,
    checks: {
      fast: ['true'],
      full: ['true'],
      final: ['true'],
      browserSmoke: {
        startupTimeoutMs: 30_000,
        navigationTimeoutMs: 15_000,
        selectorTimeoutMs: 10_000,
        settleTimeoutMs: 500,
      },
    },
    packageSkills: {},
    agents: {},
  }
}

async function fixture(): Promise<{
  root: string
  state: EpicDomainState
  checkpointSha: string
  checkpointTag: string
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'epic-recovery-'))
  await git(root, ['init'])
  await git(root, ['config', 'user.name', 'Epic Test'])
  await git(root, ['config', 'user.email', 'epic-test@example.com'])
  await bootstrapEpicGitignore(root)
  const plan = '# Approved plan\n'
  const runDirectory = path.join(root, '.pi', 'epics', 'runs', 'run-1')
  await fs.mkdir(runDirectory, { recursive: true })
  await fs.writeFile(path.join(runDirectory, 'plan.md'), plan)
  await git(root, ['add', runDirectory, '.gitignore'])
  await git(root, ['commit', '-m', 'plan checkpoint'])
  const checkpointSha = await gitOutput(root, ['rev-parse', 'HEAD'])
  const checkpointTag = 'pi-epic/run-1/plan/checkpoint'
  await git(root, ['tag', checkpointTag])
  await fs.mkdir(path.join(root, '.pi', 'epics', 'runs', 'run-1', 'tasks'), {
    recursive: true,
  })
  const epicTask = task()
  const state: EpicDomainState = {
    epicId: 'run-1',
    epic: 'Recovery test',
    repositoryRoot: root,
    scoutRound: 0,
    maxScoutRounds: 3,
    planPath: path.join(runDirectory, 'plan.md'),
    planRevision: 1,
    planApproved: true,
    approvedPlanHash: hashPlan(plan),
    tasks: [epicTask],
    currentTaskIndex: 0,
    taskApproved: true,
    implementationAttempt: 0,
    maxRepairsPerItem: 1,
    maxAcceptancePlanRepairs: 2,
    maxTaskInfrastructureRetries: 1,
    taskVerificationTimeoutMs: 30_000,
    checkpoint: {
      kind: 'plan',
      ordinal: 0,
      sha: checkpointSha.slice(0, 10),
      tag: checkpointTag,
    },
  }
  await fs.writeFile(currentTaskArtifactPath(state), '# Task 1\n')
  return { root, state, checkpointSha, checkpointTag }
}

function context(): never {
  return {
    signal: undefined,
    ui: {
      notify: () => undefined,
      setStatus: () => undefined,
    },
  } as never
}

function dependencies(calls: string[]): EpicServiceDependencies {
  const runAgentActor: EpicServiceDependencies['runAgentActor'] = async (
    input
  ) => {
    calls.push(input.role)
    const result: AgentRunResult = {
      role: input.role,
      exitCode: 0,
      output:
        input.role === 'verification-planner'
          ? JSON.stringify({
              version: 1,
              criterionVersion: 1,
              criteria: [],
              obligations: [],
            })
          : input.role === 'handoff-writer'
            ? '# Project Handoff\n\n## Current functionality\n- Package metadata exists.\n\n## Architecture\n- package.json defines the package.\n\n## Invariants\n- Preserve package metadata.\n'
            : '',
      submission:
        input.role === 'reviewer'
          ? {
              kind: 'review',
              value: {
                passed: true,
                summary: 'Recovered implementation is valid.',
                acceptanceCriteria: [],
                reconciliation: [],
                findings: [],
              },
            }
          : undefined,
      implementation:
        input.role === 'implementer'
          ? { summary: 'Implemented the task.', checks: [] }
          : undefined,
      stderr: '',
      stdoutLogPath: path.join(input.agentRunDirectory, 'fake.log'),
    }
    if (input.submission?.kind === 'acceptance_plan_review') {
      result.submission = {
        kind: 'acceptance_plan_review',
        value: {
          approved: true,
          summary: 'The proposed checks cover the approved criteria.',
          inspectedObligationIds: input.submission.scope.ids,
          reconciliation: [],
          findings: [],
        },
      }
    }
    if (input.role === 'verification-planner') {
      assert.ok(input.acceptancePlan)
      const submission = { callId: 'plan', issues: [], accepted: true }
      result.acceptancePlan = {
        submissions: [submission], exhausted: false,
        plan: { version: input.acceptancePlan.scenarioVersion, criterionVersion: input.acceptancePlan.criterionVersion, criteria: input.acceptancePlan.criteria, obligations: [] },
      }
      await input.onPlanSubmission?.(submission, 1, result.stdoutLogPath)
      result.output = ''
    }
    return result
  }
  return { runAgentActor, timer: { setTimeout, clearTimeout } }
}

function taskPlannerFixture(
  t: TestContext,
  script: Record<string, unknown>[][],
  calls: string[]
): EpicServiceDependencies['runAgentActor'] {
  return async (input) => {
    calls.push(input.prompt)
    assert.equal(input.submission?.kind, 'task_plan')
    const contract = resolveSubmission(input.submission)
    const events: Promise<void>[] = []
    const collector = new AgentOutputCollector(input, (attempt, n) => {
      assert.ok(input.onPlanSubmission)
      events.push(input.onPlanSubmission(attempt, n, 'fake.log'))
    })
    const { output } = await runSubmissionTool(
      t,
      script,
      contract.toolName,
      (pi) => registerSubmissionTool(pi, contract),
      collector
    )
    await Promise.all(events)
    return {
      ...output,
      exitCode: output.failureReason ? 1 : 0,
      role: input.role,
      stderr: '',
      stdoutLogPath: 'fake.log',
    }
  }
}

test('task decomposition invokes task-planner with the approved plan and epic context', async () => {
  const { root, state } = await fixture()
  const calls: { role: string; prompt: string }[] = []
  try {
    const runAgentActor: EpicServiceDependencies['runAgentActor'] = async (
      input
    ) => {
      calls.push({ role: input.role, prompt: input.prompt })
      const result: AgentRunResult = {
        role: input.role,
        exitCode: 0,
        output: '',
        submission: {
          kind: 'task_plan',
          value: {
            tasks: [
              {
                id: 'T1',
                title: 'Create package metadata',
                objective: 'Create package metadata.',
                files: {
                  context: [],
                  expectedChanges: ['package.json'],
                },
                implementation: ['Create package metadata.'],
                acceptanceCriteria: ['Package metadata exists.'],
                verification: ['test -f package.json'],
                manualReviewSteps: ['Review package metadata.'],
                risks: [],
                requiredChecks: [],
                deferredChecks: [],
                reason: 'This task has no prerequisite tasks.',
              },
            ],
          },
        },
        stderr: '',
        stdoutLogPath: path.join(input.agentRunDirectory, 'fake.log'),
      }
      return result
    }
    const decompositionServices = createEpicServices(
      context(),
      () => ({ stage: 'decomposing_tasks', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
      configuration(),
      { runAgentActor, timer: { setTimeout, clearTimeout } }
    )

    const next = await decompositionServices.decompose(state)

    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.role, 'task-planner')
    assert.match(calls[0]?.prompt ?? '', /Epic:\nRecovery test/)
    assert.match(calls[0]?.prompt ?? '', /Approved plan:\n# Approved plan/)
    assert.match(calls[0]?.prompt ?? '', /less capable local LLM/)
    assert.match(calls[0]?.prompt ?? '', /Optimize for reliable execution/)
    assert.match(calls[0]?.prompt ?? '', /Intermediate milestones are valid/)
    assert.doesNotMatch(calls[0]?.prompt ?? '', /fewest cohesive/)
    assert.deepEqual(
      next.tasks?.map((item) => item.id),
      ['T1']
    )
    assert.deepEqual(next.tasks?.[0]?.files, {
      context: [],
      expectedChanges: ['package.json'],
    })
    const artifact = await fs.readFile(currentTaskArtifactPath(next), 'utf8')
    assert.match(artifact, /## Files\n### Context/)
    assert.match(artifact, /### Expected Changes\n- package\.json/)
    assert.doesNotMatch(artifact, /## Scope/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('task decomposition repairs an invalid check policy before persisting tasks', async (t) => {
  const { root, state } = await fixture()
  const calls: string[] = []
  try {
    const invalidTask = {
      id: 'T1',
      title: 'Interactive behavior',
      objective: 'Add interaction.',
      files: { context: [], expectedChanges: [] },
      implementation: ['Add interaction.'],
      acceptanceCriteria: ['Interaction works.'],
      verification: ['Browser smoke test'],
      manualReviewSteps: ['Exercise the interaction in a browser.'],
      risks: [],
      requiredChecks: ['focused-tests'],
      deferredChecks: [],
      reason: 'Browser verification is required.',
    }
    const validTask = {
      ...invalidTask,
      requiredChecks: [],
      reason: 'Browser verification is manual.',
    }
    const runAgentActor = taskPlannerFixture(
      t,
      [[{ tasks: [invalidTask] }], [{ tasks: [validTask] }]],
      calls
    )
    const decompositionServices = createEpicServices(
      context(),
      () => ({ stage: 'decomposing_tasks', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
      configuration(),
      { runAgentActor, timer: { setTimeout, clearTimeout } }
    )

    const next = await decompositionServices.decompose(state)

    assert.equal(calls.length, 1)
    assert.deepEqual(next.tasks?.[0]?.requiredChecks, [])
    const events = await loadEpicEvents(state)
    const metrics = events.find(event => event.type === 'agent_finished')?.payload.submissionMetrics
    assert.deepEqual(metrics, {
      tool: 'submit_task_plan', attempts: 2, accepted: true, exhausted: false,
      identical: 0, unchanged: 0, retryMs: 0, exampleRetries: 0, exampleRecoveries: 0,
      errorCodes: { unavailable_check: 1 },
    })
    await decompositionServices.checks(next, 'final')
    const report = await fs.readFile(path.join(root, '.pi', 'epics', 'runs', state.epicId, 'report.md'), 'utf8')
    assert.match(report, /Latest final checks passed/)
    assert.match(report, /task-planner .*submit_task_plan.*2 \| 1\/2 \(50%\).*1 \| 1.00 \| 0/)
    assert.match(report, /unavailable_check.*× 1/)
    assert.equal(calls.length, 1)
    assert.equal(
      events.filter((event) => event.type === 'task_decomposition_rejected')
        .length,
      1
    )
    assert.equal(
      events.filter((event) => event.type === 'tasks_decomposed').length,
      1
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('task decomposition repairs malformed submissions and escalates after its repair budget', async (t) => {
  const { root, state } = await fixture()
  const calls: string[] = []
  try {
    const runAgentActor = taskPlannerFixture(t, [[{}], [{}], [{}]], calls)
    const decompositionServices = createEpicServices(
      context(),
      () => ({ stage: 'decomposing_tasks', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
      configuration(),
      { runAgentActor, timer: { setTimeout, clearTimeout } }
    )

    await assert.rejects(
      decompositionServices.decompose(state),
      /exhausted corrections/
    )
    assert.equal(calls.length, 1)
    const events = await loadEpicEvents(state)
    const report = await fs.readFile(path.join(root, '.pi', 'epics', 'runs', state.epicId, 'report.md'), 'utf8')
    assert.match(report, /task-planner .*submit_task_plan.*0\/1 \(0%\).*3\/3 \(100%\).*2 \| — \| 1 \|/)
    assert.match(report, /task-planner .*submit_task_plan.*\| 2 \| 0 \| — \| .*required.*× 3/)
    assert.equal(
      events.filter((e) => e.type === 'task_decomposition_rejected').length,
      3
    )
    assert.equal(
      events.some((e) => e.type === 'tasks_decomposed'),
      false
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('task decomposition can repair malformed submissions with a valid manifest', async (t) => {
  const { root, state } = await fixture()
  const calls: string[] = []
  try {
    const runAgentActor = taskPlannerFixture(
      t,
      [
        [{}],
        [
          {
            tasks: [
              {
                id: 'T1',
                title: 'Valid task',
                objective: 'Produce a valid task.',
                files: { context: [], expectedChanges: [] },
                implementation: ['Implement the task.'],
                acceptanceCriteria: ['The task is complete.'],
                verification: ['git diff --check'],
                manualReviewSteps: ['Review the result.'],
                risks: [],
                requiredChecks: ['diff-check'],
                deferredChecks: [],
                reason: 'The diff must be valid.',
              },
            ],
          },
        ],
      ],
      calls
    )
    const decompositionServices = createEpicServices(
      context(),
      () => ({ stage: 'decomposing_tasks', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
      configuration(),
      { runAgentActor, timer: { setTimeout, clearTimeout } }
    )

    const next = await decompositionServices.decompose(state)

    assert.equal(calls.length, 1)
    assert.equal(next.tasks?.[0]?.id, 'T1')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('task decomposition does not retry an agent execution failure', async () => {
  const { root, state } = await fixture()
  let calls = 0
  try {
    const runAgentActor: EpicServiceDependencies['runAgentActor'] = async (
      input
    ) => {
      calls += 1
      return {
        role: input.role,
        exitCode: 1,
        output: '',
        stderr: 'provider unavailable',
        stdoutLogPath: path.join(input.agentRunDirectory, 'fake.log'),
      }
    }
    const decompositionServices = createEpicServices(
      context(),
      () => ({ stage: 'decomposing_tasks', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
      configuration(),
      { runAgentActor, timer: { setTimeout, clearTimeout } }
    )

    await assert.rejects(
      decompositionServices.decompose(state),
      /Task decomposition failed: provider unavailable/
    )
    assert.equal(calls, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

function services(calls: string[]): ReturnType<typeof createEpicServices> {
  return createEpicServices(
    context(),
    () => ({ stage: 'implementing', wait: 'active' }),
    { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
    configuration(),
    dependencies(calls)
  )
}

async function addDirtyPackageFiles(root: string): Promise<void> {
  await fs.writeFile(path.join(root, 'package.json'), '{"name":"recovered"}\n')
  await fs.writeFile(
    path.join(root, 'package-lock.json'),
    '{"lockfileVersion":3}\n'
  )
}

async function journalImplementer(
  state: EpicDomainState,
  invocationId: string,
  exitCode?: number
): Promise<void> {
  await appendEvent(
    state,
    'implementing',
    '2026-08-16T00:00:00.000Z',
    'agent_started',
    {
      invocationId,
      role: 'implementer',
      action: 'implementation',
      taskId: 'T1',
    }
  )
  if (exitCode !== undefined) {
    await appendEvent(
      state,
      'implementing',
      '2026-08-16T00:00:01.000Z',
      'agent_finished',
      {
        invocationId,
        role: 'implementer',
        action: 'implementation',
        taskId: 'T1',
        exitCode,
      }
    )
  }
}

test('successful interrupted implementation is recovered without a duplicate agent run', async () => {
  const { root, state, checkpointSha } = await fixture()
  try {
    await addDirtyPackageFiles(root)
    await journalImplementer(state, 'prior-success', 0)
    const calls: string[] = []

    const next = await services(calls).implement(state)

    assert.deepEqual(calls, [])
    assert.equal(next.taskBaselineSha, checkpointSha)
    assert.equal(next.implementationAttempt, 1)
    const diffPath = next.lastDiffPath
    assert.ok(diffPath)
    assert.match(await fs.readFile(diffPath, 'utf8'), /package\.json/)
    const events = await loadEpicEvents(state)
    assert.equal(
      events.filter((event) => event.type === 'task_diff_updated').length,
      1
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('failed interrupted implementation retries while preserving planned and tool-generated files', async () => {
  const { root, state } = await fixture()
  try {
    await addDirtyPackageFiles(root)
    await journalImplementer(state, 'prior-failure', 1)
    const calls: string[] = []

    const next = await services(calls).implement(state)

    assert.deepEqual(calls, ['implementer'])
    const ledger = JSON.parse(await fs.readFile(taskVerificationPath(next), 'utf8'))
    assert.deepEqual(ledger.initialImplementation, { summary: 'Implemented the task.', checks: [] })
    assert.equal(next.implementationAttempt, 1)
    assert.equal(
      await fs.readFile(path.join(root, 'package.json'), 'utf8'),
      '{"name":"recovered"}\n'
    )
    assert.equal(
      await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'),
      '{"lockfileVersion":3}\n'
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('ambiguous dirty recovery fails without changing the worktree or journal', async () => {
  const { root, state } = await fixture()
  try {
    await addDirtyPackageFiles(root)
    const beforePackage = await fs.readFile(
      path.join(root, 'package.json'),
      'utf8'
    )
    const beforeEvents = await loadEpicEvents(state)

    await assert.rejects(
      () => services([]).implement(state),
      /Incomplete task recovery: the event journal has no implementer start/
    )
    assert.equal(
      await fs.readFile(path.join(root, 'package.json'), 'utf8'),
      beforePackage
    )
    assert.deepEqual(await loadEpicEvents(state), beforeEvents)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('recovered task reaches review, checkpoints once, and gives T2 a clean baseline', async () => {
  const { root, state } = await fixture()
  try {
    await addDirtyPackageFiles(root)
    await journalImplementer(state, 'prior-success', 0)
    const secondTask: EpicTask = {
      ...task(),
      id: 'T2',
      title: 'Create second file',
      files: { context: [], expectedChanges: ['second.txt'] },
    }
    const firstTask = state.tasks?.[0]
    assert.ok(firstTask)
    const initial = { ...state, tasks: [firstTask, secondTask] }
    const calls: string[] = []
    const implementerPrompts: string[] = []
    const base = dependencies(calls)
    const epicServices = createEpicServices(
      context(),
      () => ({ stage: 'implementing', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
      configuration(),
      {
        ...base,
        runAgentActor: async input => {
          if (input.role === 'implementer') implementerPrompts.push(input.prompt)
          return base.runAgentActor(input)
        },
      }
    )
    const accepted = await awaitingAcceptedTask(initial, epicServices)
    assert.deepEqual(calls, ['verification-planner', 'verification-plan-reviewer', 'reviewer'])

    const checkpointed = await epicServices.checkpointTask(accepted)
    assert.equal(checkpointed.checkpoint?.kind, 'task')
    assert.equal(checkpointed.checkpoint?.ordinal, 1)
    const checkpoint = checkpointed.checkpoint
    assert.ok(checkpoint)
    assert.equal(
      await gitOutput(root, ['rev-parse', 'HEAD']),
      await gitOutput(root, ['rev-parse', checkpoint.tag])
    )

    const nextState: EpicDomainState = {
      ...checkpointed,
      currentTaskIndex: 1,
      taskApproved: true,
      taskBaselineSha: undefined,
    }
    await fs.writeFile(currentTaskArtifactPath(nextState), '# Task 2\n')
    const t2 = await epicServices.implement(nextState)
    assert.equal(
      t2.taskBaselineSha,
      await gitOutput(root, ['rev-parse', 'HEAD'])
    )
    assert.deepEqual(calls, ['verification-planner', 'verification-plan-reviewer', 'reviewer', 'handoff-writer', 'implementer'])
    assert.equal(implementerPrompts.length, 1)
    assert.match(implementerPrompts[0], /# Project Handoff/)
    assert.match(implementerPrompts[0], /Package metadata exists/)
    assert.ok(implementerPrompts[0].indexOf('# Project Handoff') < implementerPrompts[0].indexOf('Implement only the current approved task'))
    assert.equal(await fs.readFile(currentTaskArtifactPath(nextState), 'utf8'), '# Task 2\n')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function awaitingAcceptedTask(
  state: EpicDomainState,
  epicServices: ReturnType<typeof createEpicServices>
): Promise<EpicDomainState> {
  const actor = createActor(createTaskExecutionMachine(epicServices), {
    input: { domain: state },
  })
  try {
    actor.start()
    actor.send({ type: 'TASK.APPROVE' })
    await waitFor(actor, snapshot => snapshot.value === 'awaitingReview', { timeout: 5_000 })
    const record = await new VerificationStore(taskVerificationPath(state), {
      now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0,
    }).read()
    const review = record.manualReviews.at(-1)
    assert.ok(review)
    actor.send({ type: 'TASK.DECIDE', request: {
      kind: 'update_manual_review', identity: review.identity, reportId: review.reportId,
      itemId: review.items[0].id, status: 'passed', observation: '', reason: 'Inspected package metadata.',
    } })
    await waitFor(actor, snapshot => snapshot.value === 'awaitingReview', { timeout: 5_000 })
    actor.send({ type: 'TASK.APPROVE' })
    const done = await waitFor(actor, snapshot => snapshot.status === 'done', { timeout: 5_000 })
    const output = validateTaskExecutionResult(done.output)
    assert.equal(output.kind, 'completed')
    return output.domain
  } finally {
    actor.stop()
  }
}

test('final task generates a checkpointed handoff only after approval, and failed generation retries', async () => {
  const { root, state } = await fixture()
  const calls: string[] = []
  const base = dependencies(calls)
  let attempts = 0
  const epicServices = createEpicServices(context(), () => ({ stage: 'final_verification', wait: 'active' }),
    { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 }, configuration(), {
      ...base,
      runAgentActor: async invocation => {
        const result = await base.runAgentActor(invocation)
        if (invocation.role === 'handoff-writer') {
          attempts++
          if (attempts === 1) return { ...result, exitCode: 1, stderr: 'Writer unavailable' }
        }
        return result
      },
    })
  try {
    const baseline = await gitOutput(root, ['rev-parse', 'HEAD'])
    await new VerificationStore(taskVerificationPath(state), {
      now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0,
    }).initialize(state)
    await assert.rejects(epicServices.checkpointTask({ ...state, taskBaselineSha: baseline }), /acceptance of the current attempt and report/)
    assert.deepEqual(calls, [])
    const accepted = await awaitingAcceptedTask(state, epicServices)
    assert.equal(attempts, 0)
    const artifact = await fs.readFile(currentTaskArtifactPath(accepted), 'utf8')
    await assert.rejects(epicServices.checkpointTask(accepted), /Handoff writer failed: Writer unavailable/)
    assert.equal(await gitOutput(root, ['rev-parse', 'HEAD']), baseline)
    await assert.rejects(fs.access(taskHandoffPath(accepted, 0)), { code: 'ENOENT' })
    const completed = await epicServices.checkpointTask(accepted)
    assert.equal(attempts, 2)
    assert.equal(completed.checkpoint?.kind, 'task')
    const stored = await gitOutput(root, ['show', 'HEAD:.pi/epics/runs/run-1/handoffs/task-001.md'])
    assert.match(stored, /# Project Handoff/)
    assert.equal(await fs.readFile(currentTaskArtifactPath(accepted), 'utf8'), artifact)
    const events = await loadEpicEvents(accepted)
    assert.equal(events.filter(event => event.type === 'agent_started' && event.payload.role === 'handoff-writer').length, 2)
    assert.equal(events.filter(event => event.type === 'task_handoff_prepared').length, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('checkpoint retry reuses an already generated handoff after a Git lock failure', async () => {
  const { root, state } = await fixture()
  const calls: string[] = []
  const base = dependencies(calls)
  const lock = path.join(root, '.git', 'index.lock')
  const epicServices = createEpicServices(context(), () => ({ stage: 'final_verification', wait: 'active' }),
    { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 }, configuration(), {
      ...base,
      runAgentActor: async invocation => {
        const result = await base.runAgentActor(invocation)
        if (invocation.role === 'handoff-writer') await fs.writeFile(lock, '')
        return result
      },
    })
  try {
    const accepted = await awaitingAcceptedTask(state, epicServices)
    await assert.rejects(epicServices.checkpointTask(accepted), /index\.lock/)
    const generated = await fs.readFile(taskHandoffPath(accepted, 0), 'utf8')
    await fs.rm(lock)
    const completed = await epicServices.checkpointTask(accepted)
    assert.equal(completed.checkpoint?.kind, 'task')
    assert.equal(calls.filter(role => role === 'handoff-writer').length, 1)
    assert.equal(await fs.readFile(taskHandoffPath(accepted, 0), 'utf8'), generated)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('application changes during handoff generation require revalidation and block checkpointing', async () => {
  const { root, state } = await fixture()
  const base = dependencies([])
  const epicServices = createEpicServices(context(), () => ({ stage: 'final_verification', wait: 'active' }),
    { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 }, configuration(), {
      ...base,
      runAgentActor: async invocation => {
        const result = await base.runAgentActor(invocation)
        if (invocation.role === 'handoff-writer') await fs.writeFile(path.join(root, 'concurrent.txt'), 'Concurrent change\n')
        return result
      },
    })
  try {
    const accepted = await awaitingAcceptedTask(state, epicServices)
    const baseline = await gitOutput(root, ['rev-parse', 'HEAD'])
    await assert.rejects(epicServices.checkpointTask(accepted), error =>
      error instanceof RecoverableRepositoryError && error.requiresRevalidation &&
      error.message.includes('changed during handoff generation'))
    assert.equal(await gitOutput(root, ['rev-parse', 'HEAD']), baseline)
    assert.equal(accepted.currentTaskIndex, 0)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

for (const scenario of ['large staged diff', 'large untracked diff'] as const) {
  test(`handoff guard detects changes hidden by ${scenario}`, async () => {
    const { root, state } = await fixture()
    const base = dependencies([])
    const target = path.join(root, 'z.txt')
    const epicServices = createEpicServices(context(), () => ({ stage: 'final_verification', wait: 'active' }),
      { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 }, configuration(), {
        ...base,
        runAgentActor: async invocation => {
          const result = await base.runAgentActor(invocation)
          if (invocation.role === 'handoff-writer')
            await fs.writeFile(target, 'Changed during handoff\n')
          return result
        },
      })
    try {
      const accepted = await awaitingAcceptedTask(state, epicServices)
      const baseline = await gitOutput(root, ['rev-parse', 'HEAD'])
      await fs.writeFile(path.join(root, 'a.txt'), 'x'.repeat(155_000) + '\n')
      if (scenario === 'large staged diff') await git(root, ['add', 'a.txt'])
      await fs.writeFile(target, 'Original\n')
      const promptDiff = await getTaskDiff(root, baseline)
      await assert.rejects(epicServices.checkpointTask(accepted), error =>
        error instanceof RecoverableRepositoryError && error.requiresRevalidation &&
        error.message.includes('changed during handoff generation'))
      assert.equal(await getTaskDiff(root, baseline), promptDiff)
      assert.equal(await gitOutput(root, ['rev-parse', 'HEAD']), baseline)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
}

test('structured discovery and revision preserve human edits and approved Markdown integrity', async (t) => {
  const { root, state } = await fixture()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const report = {
    epicSummary: 'Metadata',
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
  }
  const runAgentActor: EpicServiceDependencies['runAgentActor'] = async (
    input
  ) => {
    const context = input.submission
    assert.ok(context)
    const value =
      context.kind === 'scout_report'
        ? report
        : context.kind === 'plan' && context.mode === 'revision'
          ? {
              status: 'ready',
              plan: {
                ...draftPlan,
                objective: 'Add package metadata',
                revisionLog: [
                  ...draftPlan.revisionLog,
                  'Clarified package metadata',
                ],
              },
            }
          : { status: 'ready', plan: draftPlan }
    return {
      role: input.role,
      submission: { kind: context.kind, value },
      exitCode: 0,
      output: 'Ignored prose',
      stderr: '',
      stdoutLogPath: 'fake.log',
    }
  }
  const services = createEpicServices(
    context(),
    () => ({ stage: 'planning', wait: 'active' }),
    { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 },
    configuration(),
    { runAgentActor, timer: { setTimeout, clearTimeout } }
  )
  const discovered = await services.scout({
    ...state,
    planApproved: false,
    approvedPlanHash: undefined,
    planRevision: 0,
  })
  const planned = await services.plan(discovered.state, discovered.report)
  assert.equal(planned.result.status, 'ready')
  await fs.appendFile(state.planPath, 'R: Clarify package metadata\n')
  await assert.rejects(services.approvePlan(planned.state), /unresolved/)
  const revised = await services.reviewPlan(planned.state)
  assert.equal(revised.state.planRevision, 2)
  const markdown = await fs.readFile(state.planPath, 'utf8')
  assert.match(markdown, /Initial draft\n- Clarified package metadata/)
  await fs.appendFile(state.planPath, 'Human addition\n')
  const approved = await services.approvePlan(revised.state)
  assert.equal(
    approved.approvedPlanHash,
    hashPlan(markdown + 'Human addition\n')
  )
  await fs.appendFile(state.planPath, 'Later edit\n')
  await assert.rejects(services.decompose(approved), /changed after approval/)
})

test('source review retries when the candidate changes beyond the prompt diff', async (t) => {
  const { root, state, checkpointSha } = await fixture()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  state.taskBaselineSha = checkpointSha
  const task = state.tasks?.[0]
  assert.ok(task)
  task.acceptanceCriteria = ['Use the helper.']
  const clock = { now: () => '2026-08-16T00:00:00.000Z', nowMs: () => 0 }
  const store = new VerificationStore(taskVerificationPath(state), clock)
  const record = await store.initialize(state)
  record.plan = {
    version: 1,
    criterionVersion: record.criterionVersion,
    criteria: record.criteria,
    obligations: [{
      id: 'trace',
      criterionId: record.criteria[0].id,
      expected: 'Uses helper',
      method: 'source_review',
      question: 'Trace the helper call.',
    }],
  }
  await store.write(record)
  await fs.writeFile(path.join(root, 'a.txt'), 'x'.repeat(155_000))
  const target = path.join(root, 'z.js')
  await fs.writeFile(target, 'helper(1)')
  const diff = await getTaskDiff(root, checkpointSha)
  const base = dependencies([])
  let reviews = 0
  const services = createEpicServices(context(), () => ({ stage: 'verifying_acceptance', wait: 'active' }),
    clock, configuration(), {
      ...base,
      runAgentActor: async input => {
        const result = await base.runAgentActor(input)
        if (input.submission?.kind === 'source_review') {
          const explanation = await fs.readFile(target, 'utf8')
          if (++reviews === 1) await fs.writeFile(target, 'helper(2)')
          result.submission = {
            kind: 'source_review',
            value: { results: [{
              obligationId: 'trace', outcome: 'pass', explanation,
              references: [{ path: 'z.js', startLine: 1, endLine: 1 }],
            }] },
          }
        }
        return result
      },
    })
  await services.verifyTask(state, new AbortController().signal)
  const verified = await store.read()
  assert.equal(await getTaskDiff(root, checkpointSha), diff)
  assert.equal(reviews, 2)
  assert.match(verified.invocations[0].reason, /Candidate changed during source review/)
  assert.equal(verified.cycles[0].evidence[0].source?.explanation, 'helper(2)')
})
