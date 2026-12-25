import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import type { AgentRunResult } from '../pi/extensions/epic/agents.ts'
import { resolveAgentProfile } from '../pi/extensions/epic/agent-profiles.ts'
import { taskHandoffPath } from '../pi/extensions/epic/artifact-paths.ts'
import { resolveEpicConfiguration } from '../pi/extensions/epic/configuration.ts'
import {
  readTaskHandoff,
  validateHandoffMarkdown,
} from '../pi/extensions/epic/handoff-store.ts'
import {
  prepareTaskHandoff,
  withTaskHandoff,
  type TaskHandoffInput,
} from '../pi/extensions/epic/task-handoff.ts'
import type {
  AgentRole,
  EpicDomainState,
  EpicTask,
} from '../pi/extensions/epic/types.ts'

const firstSummary =
  '# Project Handoff\n\n## Current functionality\n- Phaser initializes.\n\n## Architecture\n- src/main.js configures Phaser.\n- GameScene is an empty shell.\n\n## Invariants\n- Keep the canvas working.\n'
const secondSummary =
  '# Project Handoff\n\n## Current functionality\n- Phaser initializes with a playable paddle and ball.\n\n## Architecture\n- src/main.js configures Phaser.\n- GameScene handles input and Arcade Physics.\n\n## Invariants\n- Keep the canvas and paddle controls working.\n\n## Caveats\n- Browser behavior was confirmed manually.\n'

function task(id: string): EpicTask {
  return {
    id,
    title: id,
    objective: 'Build the game.',
    files: { context: ['src/main.js'], expectedChanges: ['src/main.js'] },
    implementation: ['Implement the task.'],
    acceptanceCriteria: ['The canvas works.'],
    verification: [],
    manualReviewSteps: [],
    risks: [],
    requiredChecks: [],
    deferredChecks: [],
    reason: 'No checks available.',
  }
}

function domain(root: string, taskIndex: number): EpicDomainState {
  return {
    epicId: 'game-run',
    epic: 'Build Arkanoid.',
    repositoryRoot: root,
    scoutRound: 1,
    maxScoutRounds: 3,
    planPath: path.join(root, 'plan.md'),
    planRevision: 1,
    planApproved: true,
    tasks: [task('T1'), task('T2'), task('T3')],
    currentTaskIndex: taskIndex,
    taskApproved: true,
    implementationAttempt: 1,
    maxRepairsPerItem: 3,
    maxAcceptancePlanRepairs: 2,
    maxTaskInfrastructureRetries: 1,
    taskVerificationTimeoutMs: 30_000,
    taskBaselineSha: 'baseline',
  }
}

function input(taskId: string, reportId: string): TaskHandoffInput {
  return {
    plan: '# Implementation Plan\nBuild the game.',
    taskArtifact: `# Task ${taskId}`,
    diff: 'diff --git a/src/main.js b/src/main.js\n+createGame()',
    applicationFingerprint: 'application-content',
    report: {
      id: reportId,
      taskId,
      identity: 'accepted-attempt',
      criterionVersion: 1,
      readiness: 'needs_manual_confirmation',
      findings: [],
      criteria: [],
      unresolved: [],
      problems: ['Automated browser evidence unavailable.'],
      history: [],
      usage: {
        repairs: 0,
        infrastructure: 0,
        repairsPerItemLimit: 3,
        repairItems: [],
        infrastructureLimit: 1,
        remainingMs: 500,
        consumedMs: 500,
      },
      grants: [],
      artifacts: [],
      invocations: [],
    },
    manualReview: {
      taskId,
      identity: 'accepted-attempt',
      reportId,
      createdAt: 100,
      items: [
        {
          id: `${taskId}:MR1`,
          text: 'Inspect the canvas.',
          status: 'passed',
          observation: 'Canvas works.',
          updatedAt: 101,
        },
      ],
    },
    decisions: [
      {
        kind: 'approve',
        identity: 'accepted-attempt',
        reportId,
        obligations: [],
        reason: 'Confirmed manually.',
        at: 102,
      },
    ],
  }
}

function result(output: string, exitCode: number): AgentRunResult {
  return {
    role: 'handoff-writer',
    exitCode,
    output,
    stderr: '',
    stdoutLogPath: '/tmp/handoff.log',
  }
}

test('two handoffs consolidate prior context and task 3 receives only the latest summary', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  try {
    const first = domain(root, 0)
    assert.equal(
      await withTaskHandoff(first, 'implementer', 'Implement T1'),
      'Implement T1'
    )
    await prepareTaskHandoff(first, input('T1', 'report-1'), async (prompt) => {
      assert.match(prompt, /first task; no previous handoff/)
      assert.match(prompt, /Canvas works/)
      assert.match(prompt, /Confirmed manually/)
      return result(firstSummary, 0)
    })
    const firstFile = await fs.readFile(taskHandoffPath(first, 0), 'utf8')
    await prepareTaskHandoff(
      domain(root, 1),
      input('T2', 'report-2'),
      async (prompt) => {
        assert.equal(prompt.split(firstSummary).length - 1, 1)
        assert.match(prompt, /without duplication; replace superseded details/)
        assert.match(prompt, /approximately 1,000 words/)
        assert.match(prompt, /Final task diff:/)
        return result(secondSummary, 0)
      }
    )
    const roles: AgentRole[] = [
      'implementer',
      'reviewer',
      'task-reviewer',
      'verification-planner',
      'verification-plan-reviewer',
      'verifier',
    ]
    for (const role of roles) {
      const prompt = await withTaskHandoff(
        domain(root, 2),
        role,
        'Repair feedback: Fix the ball.'
      )
      assert.equal(prompt.split('# Project Handoff').length - 1, 1)
      assert.match(prompt, /Phaser initializes with a playable paddle and ball/)
      assert.match(prompt, /background context; the current approved task/)
      assert.ok(
        prompt.indexOf('# Project Handoff') < prompt.indexOf('Repair feedback:')
      )
      assert.doesNotMatch(prompt, /empty shell|epic-handoff|inputHash/)
    }
    for (const role of [
      'scout',
      'planner',
      'task-planner',
      'plan-reviewer',
      'handoff-writer',
    ] as const)
      assert.equal(
        await withTaskHandoff(domain(root, 2), role, 'Original instructions'),
        'Original instructions'
      )
    assert.equal(
      await fs.readFile(taskHandoffPath(first, 0), 'utf8'),
      firstFile
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('handoffs reuse identical inputs and regenerate after a new report or changed diff', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  const state = domain(root, 0)
  let calls = 0
  const run = async () => {
    calls++
    return result(firstSummary, 0)
  }
  try {
    assert.equal(
      (await prepareTaskHandoff(state, input('T1', 'r1'), run)).reused,
      false
    )
    assert.equal(
      (await prepareTaskHandoff(state, input('T1', 'r1'), run)).reused,
      true
    )
    assert.equal(calls, 1)
    await prepareTaskHandoff(state, input('T1', 'r2'), run)
    await prepareTaskHandoff(
      state,
      { ...input('T1', 'r2'), diff: '+updated code' },
      run
    )
    assert.equal(calls, 3)
    await prepareTaskHandoff(
      state,
      { ...input('T1', 'r2'), diff: '+updated code', applicationFingerprint: 'changed-content' },
      run
    )
    assert.equal(calls, 4)
    assert.equal((await readTaskHandoff(state, 0))?.metadata.reportId, 'r2')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a missing predecessor explicitly rejects incompatible runs without backfilling', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  try {
    const state = domain(root, 1)
    await assert.rejects(
      withTaskHandoff(state, 'implementer', 'Work'),
      /incompatible.*predecessor.*missing.*No compatibility migration or backfill/
    )
    await assert.rejects(
      prepareTaskHandoff(state, input('T2', 'r2'), async () =>
        assert.fail('Writer must not run')
      ),
      /incompatible/
    )
    assert.equal(await readTaskHandoff(state, 0), undefined)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('failed, interrupted, and invalid generation creates no handoff and can be retried', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  const state = domain(root, 0)
  try {
    await assert.rejects(
      prepareTaskHandoff(state, input('T1', 'r1'), async () => ({
        ...result('', 1),
        stderr: 'Provider unavailable',
      })),
      /Handoff writer failed: Provider unavailable/
    )
    await assert.rejects(
      prepareTaskHandoff(state, input('T1', 'r1'), async () => {
        throw new Error('Aborted')
      }),
      /Aborted/
    )
    await assert.rejects(
      prepareTaskHandoff(state, input('T1', 'r1'), async () =>
        result('# Wrong output', 0)
      ),
      /must begin/
    )
    assert.equal(await readTaskHandoff(state, 0), undefined)
    await prepareTaskHandoff(state, input('T1', 'r1'), async () =>
      result(firstSummary, 0)
    )
    assert.equal((await readTaskHandoff(state, 0))?.markdown, firstSummary)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('corrupt or mismatched handoffs fail explicitly instead of entering agent context', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  const state = domain(root, 0)
  try {
    await prepareTaskHandoff(state, input('T1', 'r1'), async () =>
      result(firstSummary, 0)
    )
    const file = taskHandoffPath(state, 0)
    const content = await fs.readFile(file, 'utf8')
    for (const corrupt of [
      firstSummary,
      content.replace('"formatVersion":1', '"formatVersion":0'),
      content.replace('"taskId":"T1"', '"taskId":"wrong"'),
      content.replace('Phaser initializes.', 'Unrecorded edit.'),
    ]) {
      await fs.writeFile(file, corrupt)
      await assert.rejects(
        withTaskHandoff(domain(root, 1), 'reviewer', 'Review'),
        /Invalid task handoff/
      )
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('handoff Markdown requires nonempty unique sections and preserves additional context', () => {
  assert.equal(validateHandoffMarkdown(secondSummary), secondSummary)
  assert.equal(
    validateHandoffMarkdown(secondSummary.replace(/\n/g, '\r\n')),
    secondSummary
  )
  for (const invalid of [
    '```markdown\n' + firstSummary + '```',
    firstSummary.replace('## Architecture', '## Design'),
    firstSummary.replace('- Keep the canvas working.', ''),
    firstSummary + '\n## Architecture\n- Duplicate.',
    firstSummary + '<!-- epic-handoff: {} -->',
  ])
    assert.throws(() => validateHandoffMarkdown(invalid), /Handoff/)
})

test('storage failure cleans temporary output and a subsequent retry saves a complete handoff', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  const state = domain(root, 0)
  const file = taskHandoffPath(state, 0)
  try {
    await assert.rejects(
      prepareTaskHandoff(state, input('T1', 'r1'), async () => {
        await fs.mkdir(file, { recursive: true })
        return result(firstSummary, 0)
      }),
      /EISDIR|ENOTEMPTY/
    )
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['task-001.md'])
    await fs.rmdir(file)
    await prepareTaskHandoff(state, input('T1', 'r1'), async () =>
      result(firstSummary, 0)
    )
    assert.equal((await readTaskHandoff(state, 0))?.markdown, firstSummary)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('handoff writer uses configurable read-only profile and a bundled prompt', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-handoff-'))
  try {
    const configuration = await resolveEpicConfiguration(root)
    configuration.agents['handoff-writer'] = {
      model: 'summary-model',
      timeoutMs: 20_000,
    }
    const profile = resolveAgentProfile('handoff-writer', configuration)
    assert.equal(profile.model, 'summary-model')
    assert.equal(profile.timeoutMs, 20_000)
    assert.equal(profile.readOnly, true)
    assert.deepEqual(profile.tools, ['read', 'grep', 'find', 'ls'])
    const prompt = await fs.readFile(
      new URL('../pi/agents/handoff-writer.md', import.meta.url),
      'utf8'
    )
    assert.match(prompt, /Merge overlapping facts without duplication/)
    assert.match(prompt, /replace superseded details/)
    assert.match(prompt, /Do not describe planned work as completed/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
