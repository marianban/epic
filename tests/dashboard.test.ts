import assert from 'node:assert/strict'
import test from 'node:test'
import { projectDashboardState } from '../pi/extensions/epic/dashboard/projection.ts'
import type {
  EpicBoundaryView,
  EpicDomainState,
  EpicRunMetadata,
} from '../pi/extensions/epic/types.ts'
import type { EpicEvent } from '../pi/extensions/epic/types.ts'

const metadata: EpicRunMetadata = {
  epicId: 'run',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T01:00:00.000Z',
}
function domain(): EpicDomainState {
  return {
    epicId: 'run',
    epic: 'Ship it',
    repositoryRoot: '/repo',
    scoutRound: 0,
    maxScoutRounds: 3,
    planPath: '/repo/.pi/epics/runs/run/plan.md',
    planRevision: 1,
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
function boundary(stage: EpicBoundaryView['stage']): EpicBoundaryView {
  return {
    stage,
    wait:
      stage === 'completed' || stage === 'failed'
        ? 'terminal'
        : stage.startsWith('awaiting')
          ? 'awaiting-human'
          : 'active',
    ...(stage === 'awaiting_task_approval'
      ? { pendingHumanAction: 'approve_task' as const }
      : {}),
  }
}

test('agent time excludes an open journal start newer than the refresh timestamp', () => {
  const state: EpicDomainState = {
    ...domain(),
    tasks: [{
      id: 'task-1',
      title: 'Ship it',
      objective: 'Implement the task.',
      files: { context: [], expectedChanges: [] },
      implementation: [],
      acceptanceCriteria: [],
      verification: [],
      manualReviewSteps: [],
      risks: [],
      requiredChecks: [],
      deferredChecks: [],
      reason: 'First task',
    }],
  }
  const events: EpicEvent[] = [{
    id: 'start',
    epicId: 'run',
    type: 'agent_started',
    stage: 'planning_acceptance',
    timestamp: '2026-01-01T01:00:00.001Z',
    payload: {
      invocationId: 'verification-plan',
      role: 'verification-planner',
      action: 'acceptance scenario planning',
      taskId: 'task-1',
    },
  }]
  const project = (now: string) => projectDashboardState({
    domain: state,
    metadata,
    boundary: boundary('planning_acceptance'),
    events,
    agentProfiles: [],
    now,
  })

  const concurrent = project('2026-01-01T01:00:00.000Z')
  assert.equal(concurrent.epic.agentTimeMs, 0)
  assert.equal(concurrent.currentTask?.agentTimeMs, 0)

  const nextRefresh = project('2026-01-01T01:00:01.001Z')
  assert.equal(nextRefresh.epic.agentTimeMs, 1_000)
  assert.equal(nextRefresh.currentTask?.agentTimeMs, 1_000)
})

test('epic and pipeline share token accounting and completeness', () => {
  const cases = [
    { usages: [undefined], expected: undefined },
    { usages: [{ totalTokens: 12 }, undefined], expected: { total: 12, incomplete: true } },
    { usages: [{ totalTokens: 5, incomplete: true }], expected: { total: 5, incomplete: true } },
    { usages: [{ input: 10, output: 5, cacheRead: 3, cacheWrite: 7, reasoning: 2 }], expected: { total: 25, input: 10, output: 5, cached: 10, reasoning: 2 } },
    { usages: [{ totalTokens: 99, input: 10, output: 5, cached: 8, reasoning: 2 }], expected: { total: 99, input: 10, output: 5, cached: 8, reasoning: 2 } },
    { usages: [{ totalTokens: 0 }], expected: { total: 0 } },
    { usages: [{}], expected: undefined },
  ]
  for (const { usages, expected } of cases) {
    const events: EpicEvent[] = usages.flatMap((usage, index) => [
      { id: `start-${index}`, epicId: 'run', type: 'agent_started', stage: 'implementing', timestamp: new Date(Date.parse(metadata.createdAt) + index * 2_000).toISOString(), payload: { invocationId: String(index), role: 'reviewer', action: 'review' } },
      { id: `finish-${index}`, epicId: 'run', type: 'agent_finished', stage: 'implementing', timestamp: new Date(Date.parse(metadata.createdAt) + index * 2_000 + 1_000).toISOString(), payload: { invocationId: String(index), role: 'reviewer', action: 'review', exitCode: 0, ...(usage === undefined ? {} : { usage }) } },
    ])
    const result = projectDashboardState({
      domain: domain(), metadata, boundary: boundary('implementing'), events,
      agentProfiles: [], now: '2026-01-01T02:00:00.000Z',
    })
    assert.deepEqual(result.epic.tokens, expected)
    assert.deepEqual(result.pipeline.agents[0]?.tokens, expected)
    assert.deepEqual(result.pipeline.models[0]?.tokens, expected)
  }
})
test('dashboard projects waiting, active, and terminal boundary read models', () => {
  const waiting = projectDashboardState({
    domain: domain(),
    metadata,
    boundary: boundary('awaiting_task_approval'),
    events: [],
    agentProfiles: [],
    now: '2026-01-01T02:00:00.000Z',
  })
  assert.equal(waiting.epic.status, 'review')
  assert.equal(waiting.actionRequired?.id, 'task-action-required')
  assert.deepEqual(waiting.actionRequired?.actions[0], {
    id: 'continue-task-review',
    label: 'Continue',
    kind: 'primary',
  })
  const active = projectDashboardState({
    domain: domain(),
    metadata,
    boundary: boundary('implementing'),
    events: [],
    agentProfiles: [],
    now: '2026-01-01T02:00:00.000Z',
  })
  assert.equal(active.epic.status, 'in-progress')
  const terminal = projectDashboardState({
    domain: domain(),
    metadata,
    boundary: boundary('completed'),
    events: [],
    agentProfiles: [],
    completedAt: '2026-01-01T01:00:00.000Z',
    now: '2026-01-01T02:00:00.000Z',
  })
  assert.equal(terminal.epic.completedAt, '2026-01-01T01:00:00.000Z')
})

test('dashboard uses child escalation diagnostics when parent domain has no reason', () => {
  const escalation = projectDashboardState({
    domain: domain(),
    metadata,
    boundary: {
      stage: 'escalating',
      wait: 'awaiting-human',
      pendingHumanAction: 'resolve_escalation',
      failureDiagnostics: {
        reason: 'semantic review repair limit exhausted.',
        repairs: { fast: 0, full: 0, semantic: 2 },
      },
    },
    events: [],
    agentProfiles: [],
    now: '2026-01-01T02:00:00.000Z',
  })
  assert.equal(escalation.actionRequired?.id, 'epic-escalation')
  assert.equal(
    escalation.actionRequired?.message,
    'semantic review repair limit exhausted.'
  )
})

test('dashboard renders contextual recovery actions', () => {
  const recovery = projectDashboardState({
    domain: domain(), metadata,
    boundary: {
      stage: 'recovering', wait: 'awaiting-human', pendingHumanAction: 'resume_recovery',
      recoveryDiagnostics: {
        operation: 'checkpoint-task', reason: 'HEAD moved.',
        action: 'adopt-and-revalidate', baselineSha: 'base', candidateHeadSha: 'head',
        changedPaths: [{ path: 'src/theme.css', kind: 'modify' }],
        requiresRevalidation: true,
      },
    },
    events: [], agentProfiles: [], now: '2026-01-01T02:00:00.000Z',
  })
  assert.equal(recovery.actionRequired?.id, 'epic-recovery')
  assert.equal(recovery.actionRequired?.actions[0]?.id, 'epic-resume')
  assert.match(recovery.actionRequired?.message ?? '', /modify src\/theme.css/)
})

test('plan checkpoint links plan.md and offers Continue', () => {
  const waiting = projectDashboardState({
    domain: domain(),
    metadata,
    boundary: boundary('awaiting_plan_review'),
    events: [],
    agentProfiles: [],
    now: '2026-01-01T02:00:00.000Z',
  })
  const message = waiting.actionRequired?.message
  assert.ok(
    message?.startsWith(
      '\u001b]8;;file:///repo/.pi/epics/runs/run/plan.md\u001b\\plan.md'
    )
  )
  assert.ok(message?.includes('\u001b]8;;\u001b\\ has been created.'))
  assert.deepEqual(
    waiting.actionRequired?.actions.map(({ label, command }) => [label, command]),
    [['Continue', undefined]]
  )
})

for (const readiness of ['verified', 'issues_remaining', 'needs_manual_confirmation', undefined] as const) {
  test(`implementation checkpoint shows relevant guidance for ${readiness ?? 'missing report'}`, () => {
    const waiting = projectDashboardState({
      domain: {
        ...domain(),
        verificationReadiness: readiness,
        lastVerificationReportPath: readiness === undefined
          ? undefined
          : '/repo/.pi/epics/runs/run/reviews/acceptance.json',
        tasks: [
          {
            id: 'task-007',
            title: 'Implement checkpoint guidance',
            objective: 'Show review guidance in the checkpoint.',
            files: { context: [], expectedChanges: [] },
            implementation: ['Update the dashboard checkpoint.'],
            acceptanceCriteria: ['The checkpoint shows review guidance.'],
            verification: ['Run the focused tests.'],
            manualReviewSteps: [
              'Open the checkpoint and verify the guidance is visible.',
              'Confirm the Continue action remains available.',
            ],
            risks: [],
            requiredChecks: [],
            deferredChecks: [],
            reason: 'The steps are specific to the UI behavior.',
          },
        ],
      },
      metadata,
      boundary: boundary('awaiting_task_review'),
      events: [],
      agentProfiles: [],
      now: '2026-01-01T02:00:00.000Z',
    })

    assert.deepEqual(waiting.actionRequired?.manualReviewSteps, [
      'Open the checkpoint and verify the guidance is visible.',
      'Confirm the Continue action remains available.',
    ])
    const checkpoint = waiting.actionRequired
    assert.ok(checkpoint)
    assert.ok(!checkpoint.actions.some((action) => action.command === '/task-repair'))
    assert.ok(!checkpoint.actions.some((action) => action.command === '/epic-resume'))
    assert.doesNotMatch(checkpoint.message ?? '', /Reverify/)
    if (readiness === 'verified') {
      assert.equal(checkpoint.message, undefined)
      assert.deepEqual(checkpoint.actions[0], {
        id: 'approve-task-results',
        label: 'Continue',
        kind: 'primary',
      })
    } else {
      assert.ok(!checkpoint.actions.some((action) => action.label === 'Continue'))
      if (readiness === undefined) {
        assert.match(checkpoint.message ?? '', /No verification report is available/)
        assert.doesNotMatch(checkpoint.message ?? '', /\/task-(accept|repair)/)
      } else {
        if (readiness === 'issues_remaining') {
          assert.match(checkpoint.message ?? '', /Continue \(request fixes\)/)
        } else {
          assert.doesNotMatch(checkpoint.message ?? '', /\/task-repair/)
          assert.ok(!checkpoint.actions.some((action) => action.label === 'Repair'))
          assert.match(checkpoint.message ?? '', /Review the unresolved evidence manually/)
        }
        assert.doesNotMatch(checkpoint.message ?? '', /\/task-accept/)
        assert.match(checkpoint.message ?? '', /[Cc]hoose Continue/)
        assert.match(checkpoint.message ?? '', readiness === 'issues_remaining'
          ? /Verification found unresolved issues/
          : /Verification needs manual confirmation/)
      }
    }
    if (readiness === undefined) {
      assert.equal(checkpoint.verificationReportLink, undefined)
    } else {
      assert.ok(checkpoint.verificationReportLink?.includes('file:///repo/.pi/epics/runs/run/reviews/acceptance.md'))
      assert.ok(checkpoint.verificationReportLink?.includes('Verification report'))
    }
  })
}
