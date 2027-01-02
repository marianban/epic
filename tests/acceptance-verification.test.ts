import { implementerTask } from '../pi/extensions/epic/prompts.ts'
import { browserVerificationPrompt } from '../pi/extensions/epic/browser-verification-prompt.ts'
import { prepareAcceptancePlan } from '../pi/extensions/epic/acceptance-planning.ts'
import { reportableCommands } from '../pi/extensions/epic/probe-report.ts'
import { draftPlan } from './plan-fixture.ts'
import {
  implementationNote,
  taskHistory,
} from '../pi/extensions/epic/task-history.ts'
import { randomUUID } from 'node:crypto'
import {
  reviewFailures,
  canRepairReviewedTask,
  dismissedRepairItemIds,
} from '../pi/extensions/epic/failure-review.ts'
import { failureReviewItems } from '../pi/extensions/epic/dashboard/failure-review-items.ts'
import { editFailureReview } from '../pi/extensions/epic/dashboard/failure-review-editor.ts'
import { manualReviewSubmission } from '../pi/extensions/epic/dashboard/manual-review-submission.ts'
import { finalVerificationStatus } from '../pi/extensions/epic/final-verification-status.ts'
import { criteriaProgress } from '../pi/extensions/epic/dashboard/criteria-progress.ts'
import { projectDashboardState } from '../pi/extensions/epic/dashboard/projection.ts'
import { executionInstructions } from '../pi/extensions/epic/verification-runtime.ts'
import { browserActionContracts } from '../pi/extensions/epic/verification-contract.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import type { EpicDomainState, EpicClock } from '../pi/extensions/epic/types.ts'
import type {
  BrowserStep,
  VerificationPlan,
  VerificationOperation,
  AcceptanceEvidence,
} from '../pi/extensions/epic/verification-types.ts'
import {
  VerificationStore,
  taskVerificationPath,
} from '../pi/extensions/epic/verification-store.ts'
import {
  runTaskVerification,
  type VerificationDependencies,
} from '../pi/extensions/epic/verification-runner.ts'
import { validateVerificationPlan } from '../pi/extensions/epic/verification-plan.ts'
import { validateAcceptanceEvidence } from '../pi/extensions/epic/acceptance-validation.ts'
import {
  decideTask,
  assertAcceptedReport,
} from '../pi/extensions/epic/verification-decisions.ts'
import { BrowserExecution } from '../pi/extensions/epic/browser-execution.ts'
import { openBrowserBridge } from '../pi/extensions/epic/browser-bridge.ts'
import type { probeOutput } from '../pi/extensions/epic/browser-tool-output.ts'
import type { BrowserProbe, BrowserProbeResponse } from '../pi/extensions/epic/browser-evidence-types.ts'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { resolveEpicConfiguration } from '../pi/extensions/epic/configuration.ts'
import verifierTools from '../pi/extensions/epic/verifier-tools.ts'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { runCheckSuite } from '../pi/extensions/epic/checks.ts'
import { createActor } from 'xstate'
import { createEpicMachine } from '../pi/extensions/epic/machines/epic-machine.ts'
import { createEpicRuntime } from '../pi/extensions/epic/runtime.ts'
import type { EpicServices } from '../pi/extensions/epic/services.ts'
import { appendEvent, loadActiveEpic, persistEpicTasks } from '../pi/extensions/epic/persistence.ts'
import { constructReviewReport, reviewReportMarkdown } from '../pi/extensions/epic/verification-report.ts'
import { latestTaskRepairRequest } from '../pi/extensions/epic/task-repair-request.ts'
import { currentVerificationProblems } from '../pi/extensions/epic/verification-problems.ts'
import { reportVerificationCycle } from '../pi/extensions/epic/verification-report-cycle.ts'
import { summarizeVerificationCycle } from '../pi/extensions/epic/verification-summary.ts'
import { browserEvidenceReviewInstructions, validateBrowserEvidenceAssessment } from '../pi/extensions/epic/browser-evidence-review.ts'

const exec = promisify(execFile)
const realClock: EpicClock = {
  now: () => new Date().toISOString(),
  nowMs: () => Date.now(),
}
const timer = { setTimeout, clearTimeout }
function assertionCommand(expression: string): string {
  return `node -e "const ok=${expression}; console.log(JSON.stringify({outcome:ok?'pass':'fail',observation:ok?'Candidate is good':'Candidate defect'})); process.exitCode=ok?0:10"`
}

function shell(command: string) {
  return {
    kind: 'shell' as const,
    commandProtocol: 'verdict-v1' as const,
    command,
  }
}
async function fixture(t: TestContext, repairs = 3, clock = realClock) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'acceptance-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await exec('git', ['init', '-q'], { cwd: root })
  await fs.writeFile(path.join(root, '.gitignore'), '.pi/\n')
  await fs.writeFile(path.join(root, 'candidate.txt'), 'good')
  const state: EpicDomainState = {
    epicId: 'run',
    epic: 'fixture',
    repositoryRoot: root,
    scoutRound: 0,
    maxScoutRounds: 3,
    planPath: path.join(root, 'plan.md'),
    planRevision: 1,
    planApproved: true,
    currentTaskIndex: 0,
    taskApproved: true,
    implementationAttempt: 1,
    maxRepairsPerItem: repairs,
    maxAcceptancePlanRepairs: 2,
    maxTaskInfrastructureRetries: 1,
    taskVerificationTimeoutMs: 30_000,
    tasks: [
      {
        id: 'T1',
        title: 'Fixture',
        objective: 'Verify fixture',
        files: { context: [], expectedChanges: [] },
        implementation: [],
        acceptanceCriteria: ['Candidate is good'],
        verification: [],
        manualReviewSteps: ['Inspect the candidate'],
        risks: [],
        requiredChecks: [],
        deferredChecks: [],
        reason: 'test',
      },
    ],
  }
  const store = new VerificationStore(taskVerificationPath(state), clock)
  const record = await store.initialize(state)
  const plan: VerificationPlan = {
    version: 1,
    criterionVersion: 1,
    criteria: record.criteria,
    obligations: [
      {
        id: 'good',
        criterionId: 'T1:AC1',
        expected: 'Candidate is good',
        method: 'automated',
        execution: shell(assertionCommand(`require('fs').readFileSync('candidate.txt','utf8') === 'good'`)),
      },
    ],
  }
  record.plan = plan
  await store.write(record)
  const calls: string[] = []
  const dependencies: VerificationDependencies = {
    clock,
    createFindingId: randomUUID,
    timer,
    executablePath: undefined,
    maxOutputBytes: 5000,
    browserProbeLimits: { actionTimeoutMs: 15_000, maxFrames: 12, maxCaptureDurationMs: 10_000 },
    checks: async (current, suite, operation) => {
      assert.ok(operation.remainingMs() > 0)
      calls.push(suite)
      return {
        state: current,
        result: {
          suite,
          passed: true,
          checks: [],
          introducedFindings: [],
          preExistingFindings: [],
          deferredChecks: [],
        },
      }
    },
    review: async (current, _cycle, _operation, context) => {
      calls.push('review')
      return {
        state: current,
        result: {
          passed: true,
          summary: 'No defects',
          acceptanceCriteria: [],
          reconciliation: context.findings.map(f => ({ id: f.id, disposition: 'resolved' as const, reason: 'Fixture repair completed', evidence: 'Current fixture implementation inspected' })),
          findings: [],
        },
      }
    },
    reviewEvidence: async (current, cycle) => ({
      state: current, result: { passed: true, summary: 'Evidence independently inspected', acceptanceCriteria: [], reconciliation: [], findings: [] },
      caseInspections: [], inspectedObligationIds: cycle.evidence.filter(e => e.method === 'agent_browser' && e.conclusion).map(e => e.obligationId), limitations: [],
    }),
    repair: async (current) => {
      const saved = await store.read()
      assert.equal(saved.invocations.at(-1)?.kind, 'repair')
      calls.push('repair')
      await fs.writeFile(path.join(root, 'candidate.txt'), 'good')
      return current
    },
    reviewSource: async () => { throw new Error('Unexpected source review') },
    correctCommand: async () => { throw new Error('Unexpected correction') },
    explore: async () => {
      throw new Error('Unexpected exploration')
    },
  }
  return { root, state, store, record, plan, calls, dependencies }
}

test('task review Markdown stays separate from execution artifacts', async (t) => {
  const f = await fixture(t)
  assert.ok(f.state.tasks)
  const manifest = await persistEpicTasks(f.state, f.state.tasks)
  const run = path.join(f.root, '.pi', 'epics', 'runs', f.state.epicId)
  const taskFile = path.join(run, 'tasks', 'task-001.md')
  await fs.appendFile(taskFile, 'R: Keep this human review instruction.\n')
  const markdown = await fs.readFile(taskFile, 'utf8')
  await appendEvent(f.state, 'verifying_acceptance', realClock.now(), 'agent_finished', {
    role: 'verifier',
    browserToolMetrics: [{ tool: 'browser_verify', inputBytes: 120, responseBytes: 240, codes: [] }],
  })
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  assert.equal((await f.store.read()).report?.readiness, 'verified')
  assert.equal(manifest, path.join(run, 'artifacts', 'tasks.json'))
  assert.equal(f.store.file, path.join(run, 'artifacts', 'task-1-verification.json'))
  assert.deepEqual(await fs.readdir(path.join(run, 'tasks')), ['task-001.md'])
  assert.equal(await fs.readFile(taskFile, 'utf8'), markdown)
  const artifacts = await fs.readdir(path.join(run, 'artifacts'))
  assert.ok(artifacts.some(file => file.endsWith('-command.json')))
  assert.ok(state.lastVerificationReportPath)
  const epicReport = await fs.readFile(path.join(run, 'report.md'), 'utf8')
  const review = await fs.readFile(state.lastVerificationReportPath.replace(/\.json$/, '.md'), 'utf8')
  assert.match(epicReport, /## Epic submission statistics/)
  assert.match(epicReport, /## Browser tool reliability/)
  assert.match(epicReport, /`browser_verify` \| 1 \| 0\/1/)
  assert.ok(review.includes(epicReport.slice(epicReport.indexOf('## Epic submission statistics'))))
})

test('successful acceptance remains report-bound across candidate changes', async (t) => {
  const f = await fixture(t)
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  assert.equal(record.report?.readiness, 'verified')
  assert.equal(record.decisions.length, 0)
  assert.deepEqual(f.calls, ['fast', 'full', 'review'])
  assert.ok(state.lastVerificationReportPath)
  await assert.rejects(
    assertAcceptedReport(state, realClock),
    /Checkpoint requires/
  )
  const checklist = (await f.store.read()).manualReviews.at(-1)
  assert.ok(checklist)
  await decideTask(state, {
    kind: 'update_manual_review', identity: checklist.identity, reportId: checklist.reportId,
    itemId: checklist.items[0].id, status: 'passed', observation: '', reason: 'Inspected candidate.',
  }, realClock)
  const accepted = await decideTask(state, { kind: 'approve' }, realClock)
  await assertAcceptedReport(accepted, realClock)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'changed')
  await assertAcceptedReport(accepted, realClock)
  await decideTask(state, { kind: 'approve' }, realClock)
  // Even identical source must not let a previous report accept a new attempt.
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'good')
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const nextReport = (await f.store.read()).report
  assert.equal(nextReport?.readiness, 'verified')
  assert.notEqual(nextReport?.identity, record.report?.identity)
  assert.ok(record.report)
  await assert.rejects(
    decideTask(
      state,
      {
        kind: 'grant',
        identity: record.report.identity,
        reportId: record.report.id,
        repairs: 1,
        timeMs: 1000,
        reason: 'Old report',
      },
      realClock
    ),
    /current attempt\/report/
  )
  await assert.rejects(
    assertAcceptedReport(accepted, realClock),
    /Checkpoint requires/
  )
})

test('repair is charged before invocation, targets the criterion, then runs a final full pass', async (t) => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  assert.deepEqual(f.calls, [
    'fast',
    'full',
    'review',
    'repair',
    'fast',
    'full',
    'fast',
    'full',
    'review',
  ])
  assert.equal(record.invocations.length, 1)
  assert.equal(record.report?.readiness, 'verified')
  assert.equal(record.cycles[0]?.evidence[0]?.outcome, 'fail')
  assert.notEqual(record.cycles[0]?.identity, record.cycles[1]?.identity)
})

for (const failedSuite of ['fast', 'full'] as const) {
  for (const repairs of [0, 1]) {
    test(`${failedSuite} failure preserves independent checks and review with ${repairs} repair allowance`, async (t) => {
      const f = await fixture(t, repairs)
      const name = failedSuite === 'fast' ? 'lint' : 'build'
      const task = f.state.tasks?.[0]
      assert.ok(task)
      task.requiredChecks = [name]
      const checks = f.dependencies.checks
      let failed = false
      f.dependencies.checks = async (...args) => {
        const checked = await checks(...args)
        if (args[1] === failedSuite) {
          const passed = failed
          failed = true
          checked.result.passed = passed
          checked.result.checks.push({
            name,
            command: `npm run ${name}`,
            required: true,
            passed,
            exitCode: passed ? 0 : 1,
            durationMs: 1,
            stdoutPreview: '',
            stderrPreview: passed ? '' : 'Stage defect',
            findings: [],
            outputTruncated: false,
          })
        }
        return checked
      }
      const repair = f.dependencies.repair
      f.dependencies.repair = async (state, feedback, operation) => {
        assert.match(feedback, /Stage defect/)
        const record = await f.store.read()
        const cycle = record.cycles.at(-1)
        assert.ok(cycle)
        assert.equal(cycle.review?.passed, true)
        assert.equal(cycle.smoke, undefined)
        assert.equal(cycle.evidence[0].outcome, 'pass')
        assert.ok(cycle.full)
        return repair(state, feedback, operation)
      }
      const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
      const record = await f.store.read()
      const firstStages = ['fast', 'full', 'review']
      assert.deepEqual(f.calls, repairs
        ? [...firstStages, 'repair', 'fast', 'full', 'fast', 'full', 'review']
        : firstStages)
      assert.equal(record.invocations.filter(i => i.kind === 'repair').length, repairs)
      assert.equal(record.report?.readiness, repairs ? 'verified' : 'issues_remaining')
      if (!repairs) {
        assert.ok(record.report?.unresolved.includes(`check:${name}`))
        await assert.rejects(decideTask(state, { kind: 'approve' }, realClock), /Ordinary approval/)
      }
    })
  }
}

test('latest-report repair grant resumes an exhausted task and repairs its observed defect', async (t) => {
  const f = await fixture(t, 0)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const before = await f.store.read()
  assert.equal(before.report?.readiness, 'issues_remaining')
  const granted = await decideTask(state, latestTaskRepairRequest(
    before.report, { repairs: 1, timeMs: 300_000 }, false
  ), realClock)
  await runTaskVerification(granted, new AbortController().signal, f.dependencies)
  const after = await f.store.read()
  assert.equal(after.repairsPerItemLimit, 1)
  assert.equal(after.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(after.grants.length, 1)
  assert.equal(after.timeAllowanceMs, before.timeAllowanceMs + 300_000)
  assert.equal(after.report?.readiness, 'verified')
  assert.notEqual(after.report?.id, before.report?.id)
})

for (const repairs of [0, 3])
  test(`${repairs} repair allowance exhausts at the human report and survives replacement/resume`, async (t) => {
    const f = await fixture(t, repairs)
    await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
    f.dependencies.repair = async (state) => {
      assert.equal((await f.store.read()).invocations.at(-1)?.kind, 'repair')
      f.calls.push('repair')
      return state
    }
    const state = await runTaskVerification(
      f.state,
      new AbortController().signal,
      f.dependencies
    )
    const record = await f.store.read()
    assert.equal(
      record.invocations.filter((i) => i.kind === 'repair').length,
      repairs
    )
    assert.equal(record.report?.readiness, 'issues_remaining')
    assert.equal(record.report?.criteria.length, 1)
    await runTaskVerification(
      state,
      new AbortController().signal,
      f.dependencies
    )
    assert.equal(
      (
        await new VerificationStore(f.store.file, realClock).read()
      ).invocations.filter((i) => i.kind === 'repair').length,
      repairs
    )
  })

test('one shared infrastructure retry does not edit the application', async (t) => {
  const f = await fixture(t)
  let invocations = 0
  f.dependencies.checks = async () => {
    invocations++
    throw new Error('Tool unavailable')
  }
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  assert.equal(invocations, 3)
  assert.deepEqual(f.calls, [])
  assert.equal(
    record.invocations.filter((i) => i.kind === 'infrastructure').length,
    1
  )
  assert.equal(record.invocations.filter((i) => i.kind === 'repair').length, 0)
  assert.equal(record.report?.readiness, 'needs_manual_confirmation')
  await assert.rejects(
    decideTask(state, { kind: 'approve' }, realClock),
    /Ordinary approval/
  )
  assert.equal(
    await fs.readFile(path.join(f.root, 'candidate.txt'), 'utf8'),
    'good'
  )
})

test('deadline aborts operations and finalizes without more agent work', async (t) => {
  let now = 0
  const clock = { now: () => new Date(now).toISOString(), nowMs: () => now }
  const f = await fixture(t, 3, clock)
  f.dependencies.checks = async (_state, _suite, operation) => {
    now = 30_001
    operation.remainingMs()
    throw new Error('unreachable')
  }
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  assert.equal(record.report?.usage.remainingMs, 0)
  assert.equal(record.invocations.length, 0)
  assert.deepEqual(f.calls, [])
  assert.equal(record.report?.criteria[0]?.status, 'manual_review_pending')
})

test('ledger pauses exclude human waiting, active downtime counts, and grants preserve usage', async (t) => {
  let now = 100
  const clock = { now: () => new Date(now).toISOString(), nowMs: () => now }
  const f = await fixture(t, 3, clock)
  const r = await f.store.read()
  await f.store.start(r)
  await f.store.charge(r, 'repair', 'Concrete defect', 'T1:AC1')
  now = 1100
  assert.equal(f.store.remaining(r), 29_000)
  await f.store.pause(r)
  now = 100_000
  assert.equal(f.store.remaining(r), 29_000)
  await f.store.start(r)
  now += 2000
  assert.equal(f.store.remaining(r), 27_000)
  const replacement = new VerificationStore(f.store.file, clock)
  now += 1000
  assert.equal(replacement.remaining(await replacement.read()), 26_000)
  await replacement.grant(r, {
    repairs: 2,
    timeMs: 1000,
    reason: 'User grant',
    at: now,
  })
  assert.equal(r.repairsPerItemLimit, 5)
  assert.equal(r.invocations.length, 1)
})

test('evidence validation preserves independent results and rejects missing, contradictory, duplicate, and stale claims', async (t) => {
  const f = await fixture(t)
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const cycle = (await f.store.read()).cycles[0]
  assert.ok(cycle)
  const good = cycle.evidence[0]
  assert.ok(good)
  const firstObligation = f.plan.obligations[0]
  assert.ok(firstObligation)
  const more = {
    ...f.plan,
    obligations: [...f.plan.obligations, { ...firstObligation, id: 'second' }],
  }
  const checked = await validateAcceptanceEvidence(
    [good, { ...good, obligationId: 'second', identity: 'stale' }],
    more,
    cycle.identity,
    cycle.attempt,
    path.dirname(f.store.file)
  )
  assert.equal(checked.evidence.length, 1)
  assert.ok(checked.problems.some((p) => p.includes('second')))
  const missing = await validateAcceptanceEvidence(
    [{ ...good, artifacts: ['/missing'] }],
    f.plan,
    cycle.identity,
    cycle.attempt,
    path.dirname(f.store.file)
  )
  assert.equal(missing.evidence.length, 0)
  const contradictory = await validateAcceptanceEvidence(
    [{ ...good, outcome: 'fail' }],
    f.plan,
    cycle.identity,
    cycle.attempt,
    path.dirname(f.store.file)
  )
  assert.equal(contradictory.evidence.length, 0)
  const duplicated = await validateAcceptanceEvidence(
    [good, good],
    f.plan,
    cycle.identity,
    cycle.attempt,
    path.dirname(f.store.file)
  )
  assert.equal(duplicated.evidence.length, 0)
})

test('review Markdown links resolve after moving the run, including escaped filenames', async t => {
  const f = await fixture(t)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const report = (await f.store.read()).report
  assert.ok(report?.cycle)
  const runRoot = path.join(f.root, 'run with spaces')
  const reportPath = path.join(runRoot, 'reviews', 'acceptance.md')
  const targets = ['conclusion.json', 'probe.json', 'frame (#1).png', 'trace.zip', 'recording (#1).webm']
    .map(name => path.join(runRoot, 'artifacts', name))
  report.criteria[0].evidence = [{
    obligationId: 'visual', criterionId: 'T1:AC1', expected: 'Visible', actual: 'Visible',
    outcome: 'pass', method: 'agent_browser', artifacts: [targets[0]],
    attachments: [...targets.slice(1), targets[4]],
    identity: report.identity, attempt: 1,
  }]
  report.cycle.probes = [{
    id: 'probe', obligationId: 'visual', criterionId: 'T1:AC1',
    identity: report.identity, attempt: 1, invocationId: 'invocation',
    startedAt: 1, completedAt: 2, steps: [], observations: [],
    images: [{ id: 'image', stepIndex: 0, timestamp: 1, width: 10, height: 10, path: targets[2] }],
    runtimeErrors: [], probeErrors: [], artifact: targets[1], trace: targets[3],
  }]
  report.history = [{ ...report.cycle, artifacts: targets }]
  const markdown = reviewReportMarkdown(report, reportPath)
  const links = [...markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map(match => match[1])
  assert.equal(links.length, 9)
  assert.match(markdown, /frame%20%28%231%29\.png/)
  assert.ok(markdown.includes('[evidence](../artifacts/conclusion.json) [Watch recording (WebM)](../artifacts/recording%20%28%231%29.webm)\n'))
  assert.ok(links.every(link => link.startsWith('../artifacts/')))
  assert.deepEqual(new Set(links.map(link => path.resolve(path.dirname(reportPath), decodeURIComponent(link)))), new Set(targets))
  const movedRoot = path.join(f.root, 'moved run')
  await fs.mkdir(path.join(movedRoot, 'artifacts'), { recursive: true })
  for (const target of targets)
    await fs.writeFile(path.join(movedRoot, 'artifacts', path.basename(target)), '')
  for (const link of links)
    await fs.access(path.resolve(movedRoot, 'reviews', decodeURIComponent(link)))
  assert.throws(() => reviewReportMarkdown(report, 'relative.md'), /absolute output path/)
})

test('incomplete evidence offers manual review and rejects removed limitations decisions', async (t) => {
  const f = await fixture(t)
  f.record.plan = {
    ...f.plan,
    obligations: [
      {
        id: 'visual',
        criterionId: 'T1:AC1',
        expected: 'Looks right',
        method: 'human_only',
        reason: 'Subjective judgment',
      },
    ],
  }
  await f.store.write(f.record)
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const report = (await f.store.read()).report
  assert.ok(report)
  assert.equal(report.readiness, 'needs_manual_confirmation')
  const markdown = reviewReportMarkdown(report, '/run/reviews/acceptance.md')
  assert.doesNotMatch(markdown, /\/task-repair/)
  assert.match(markdown, /Review it manually/)
  const beforeRejectedRepair = await f.store.read()
  await assert.rejects(decideTask(state, {
    kind: 'grant', identity: report.identity, reportId: report.id,
    repairs: 1, timeMs: 300_000, reason: 'Try repairing missing evidence',
  }, realClock), /No actionable failure/)
  assert.deepEqual(await f.store.read(), beforeRejectedRepair)
  assert.doesNotMatch(markdown, /task-accept|Accept this report/)
  await assert.rejects(decideTask(state, JSON.parse(JSON.stringify({
    kind: 'accept_unresolved', identity: report.identity, reportId: report.id,
    obligations: report.unresolved, reason: 'Bypass manual review',
  })), realClock), /Unsupported task decision: accept_unresolved/)
  await assert.rejects(decideTask(state, { kind: 'approve' }, realClock), /Complete the review checklist/)
  assert.deepEqual(await f.store.read(), beforeRejectedRepair)
})

test('plans cannot omit criteria, redefine them, or remove browser assertions', () => {
  const criteria = [{ id: 'AC1', text: 'Counter increments' }]
  assert.throws(
    () =>
      validateVerificationPlan(
        { version: 1, criterionVersion: 1, criteria, obligations: [] },
        criteria,
        1
      ),
    /omitted/
  )
  assert.throws(
    () =>
      validateVerificationPlan(
        {
          version: 1,
          criterionVersion: 1,
          criteria: [{ id: 'AC1', text: 'Startup works' }],
          obligations: [],
        },
        criteria,
        1
      ),
    /changed frozen/
  )
  assert.throws(
    () =>
      validateVerificationPlan(
        {
          version: 1,
          criterionVersion: 1,
          criteria,
          obligations: [
            {
              id: 'click',
              criterionId: 'AC1',
              expected: 'Counter increments',
              method: 'automated',
              steps: [{ action: 'click', selector: 'button', value: '' }],
            },
          ],
        },
        criteria,
        1
      ),
    /assertion/
  )
})

test('agent browser plans freeze expectations without requiring executable assertions', () => {
  const criteria = [{ id: 'AC1', text: 'Counter increments' }]
  for (const steps of [undefined, [{ action: 'click', selector: 'button', value: '' }]]) {
    const plan = {
      version: 1,
      criterionVersion: 1,
      criteria,
      obligations: [{
        id: 'counter',
        criterionId: 'AC1',
        expected: 'Counter increments once after clicking',
        method: 'agent_browser',
        ...(steps ? { steps } : {}),
      }],
    }
    assert.deepEqual(validateVerificationPlan(plan, criteria, 1), plan)
  }
})

test('configuration allows zero repairs/retries and rejects obsolete settings', async (t) => {
  const f = await fixture(t)
  const file = path.join(f.root, '.pi/epic.config.json')
  await fs.writeFile(
    file,
    JSON.stringify({ maxRepairsPerItem: 0, maxTaskInfrastructureRetries: 0 })
  )
  const config = await resolveEpicConfiguration(f.root)
  assert.equal(config.maxRepairsPerItem, 0)
  assert.equal(config.maxTaskInfrastructureRetries, 0)
  await fs.writeFile(file, JSON.stringify({ maxTaskRepairs: 6 }))
  await assert.rejects(resolveEpicConfiguration(f.root), /Obsolete.*maxTaskRepairs.*maxRepairsPerItem.*No compatibility migration/)
  await fs.writeFile(file, JSON.stringify({ maxRepairsPerItem: -1 }))
  await assert.rejects(resolveEpicConfiguration(f.root), /maxRepairsPerItem/)
  await fs.writeFile(file, JSON.stringify({ maxRepairsPerItem: 1.5 }))
  await assert.rejects(resolveEpicConfiguration(f.root), /maxRepairsPerItem/)
  await fs.writeFile(file, JSON.stringify({ maxFastRepairs: 2 }))
  await assert.rejects(
    resolveEpicConfiguration(f.root),
    /Obsolete.*No compatibility migration/
  )
})

test('combined obligations aggregate partial results without treating human-only absence as a defect', async (t) => {
  const f = await fixture(t)
  f.record.plan = {
    ...f.plan,
    obligations: [
      ...f.plan.obligations,
      {
        id: 'appearance',
        criterionId: 'T1:AC1',
        expected: 'Appearance approved',
        method: 'human_only',
        reason: 'Subjective appearance',
      },
    ],
  }
  await f.store.write(f.record)
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const report = (await f.store.read()).report
  assert.equal(report?.criteria[0]?.status, 'partially_met')
  assert.equal(report?.readiness, 'needs_manual_confirmation')
  assert.equal(report?.usage.repairs, 0)
})

test('failed scheduled smoke blocks verified approval even when acceptance evidence passes', async (t) => {
  const f = await fixture(t)
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  const cycle = record.cycles.at(-1)
  assert.ok(cycle)
  cycle.smoke = {
    passed: false,
    url: 'http://127.0.0.1/',
    readySelector: 'main',
    durationMs: 0,
    server: {
      command: 'node',
      args: [],
      url: 'http://127.0.0.1/',
      stdoutPreview: '',
      stderrPreview: '',
      outputTruncated: false,
    },
    findings: [
      {
        source: 'browser-smoke',
        severity: 'error',
        category: 'infrastructure',
        message: 'Screenshot tool unavailable',
      },
    ],
  }
  const report = constructReviewReport(
    record,
    cycle.identity,
    f.store.remaining(record)
  )
  assert.equal(report.criteria[0]?.status, 'met')
  assert.equal(report.readiness, 'needs_manual_confirmation')
  assert.ok(report.unresolved.includes('check:browser-smoke'))
})

test('source and generated dependency changes preserve advisory verification results', async (t) => {
  const f = await fixture(t)
  const review = f.dependencies.review
  f.dependencies.review = async (state, cycle, operation, context) => {
    await fs.writeFile(path.join(f.root, 'candidate.txt'), 'changed')
    await fs.mkdir(path.join(f.root, 'node_modules/generated-cache'), {
      recursive: true,
    })
    await fs.writeFile(
      path.join(f.root, 'node_modules/generated-cache/metadata.json'),
      '{}'
    )
    return review(state, cycle, operation, context)
  }
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const report = (await f.store.read()).report
  assert.equal(report?.readiness, 'verified')
  assert.equal(report?.criteria[0]?.status, 'met')
  assert.equal(report?.history[0]?.evidence[0]?.outcome, 'pass')
  assert.equal(report?.history[0]?.invalidated, undefined)
  assert.equal(report?.cycle?.evidence[0]?.outcome, 'pass')
  assert.equal(report?.usage.repairs, 0)
  const checklist = (await f.store.read()).manualReviews.at(-1)
  assert.ok(checklist)
  await decideTask(state, {
    kind: 'update_manual_review', identity: checklist.identity, reportId: checklist.reportId,
    itemId: checklist.items[0].id, status: 'passed', observation: '', reason: 'Inspected candidate.',
  }, realClock)
  const accepted = await decideTask(state, { kind: 'approve' }, realClock)
  await assertAcceptedReport(accepted, realClock)
})

test('criterion revisions and explicit grants preserve charged usage and invalidate acceptance', async (t) => {
  const f = await fixture(t, 0)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const report = (await f.store.read()).report
  assert.ok(report)
  await decideTask(
    state,
    {
      kind: 'grant',
      identity: report.identity,
      reportId: report.id,
      repairs: 1,
      timeMs: 10_000,
      reason: 'One additional attempt',
    },
    realClock
  )
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.ok(record.report)
  assert.equal(record.invocations.filter((i) => i.kind === 'repair').length, 1)
  const revised = await decideTask(
    state,
    {
      kind: 'revise_criteria',
      identity: record.report.identity,
      reportId: record.report.id,
      criteria: ['New expected behavior'],
      reason: 'Requirement revised',
    },
    realClock
  )
  const saved = await f.store.read()
  assert.equal(saved.criterionVersion, 2)
  assert.equal(saved.plan, undefined)
  assert.equal(saved.report, undefined)
  assert.equal(saved.invocations.length, 1)
  assert.equal(saved.grants.length, 1)
  assert.equal(
    revised.tasks?.[0]?.acceptanceCriteria[0],
    'New expected behavior'
  )
})

test('interrupted repairs remain charged, preserve artifacts, and ordinary resume does not repeat them', async (t) => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const controller = new AbortController()
  f.dependencies.repair = async (state) => {
    controller.abort(new Error('User cancelled repair'))
    throw new Error(`Interrupted ${state.epicId}`)
  }
  await runTaskVerification(f.state, controller.signal, f.dependencies)
  const interrupted = await f.store.read()
  assert.equal(interrupted.invocations.length, 1)
  assert.equal(interrupted.invocations[0]?.completed, false)
  assert.ok(interrupted.report)
  assert.equal(interrupted.cycles[0]?.evidence[0]?.outcome, 'fail')
  f.dependencies.repair = async () => {
    assert.fail('Resume repeated an interrupted repair.')
  }
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  assert.equal(
    (await f.store.read()).invocations.filter((i) => i.kind === 'repair')
      .length,
    1
  )
})

test('persistence failure prevents launching a charged repair', async (t) => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const original = VerificationStore.prototype.write
  t.mock.method(
    VerificationStore.prototype,
    'write',
    async function (
      this: VerificationStore,
      record: Parameters<typeof original>[0]
    ) {
      if (record.invocations.some((i) => i.kind === 'repair'))
        throw new Error('Ledger disk full')
      await original.call(this, record)
    }
  )
  await assert.rejects(
    runTaskVerification(f.state, new AbortController().signal, f.dependencies),
    /Ledger disk full/
  )
  assert.equal(f.calls.includes('repair'), false)
})

test('dependency verification checks installed packages without reinstalling candidate inputs', async (t) => {
  const f = await fixture(t)
  await fs.writeFile(
    path.join(f.root, 'package.json'),
    JSON.stringify({ name: 'acceptance-fixture', version: '1.0.0' })
  )
  assert.ok(f.state.tasks?.[0])
  f.state.tasks[0].requiredChecks = ['install']
  const configuration = await resolveEpicConfiguration(f.root)
  const result = await runCheckSuite(
    'fast',
    f.state,
    realClock.now(),
    configuration,
    { signal: new AbortController().signal, remainingMs: () => 10_000 }
  )
  const install = result.checks.find((c) => c.name === 'install')
  assert.equal(install?.command, 'npm ls --all --json')
  assert.equal(install?.passed, true)
  assert.deepEqual(install?.findings, [])
  assert.deepEqual(result.introducedFindings, [])
  await assert.rejects(
    fs.access(path.join(f.root, 'package-lock.json')),
    /ENOENT/
  )
})

test('reopening an active native snapshot finalizes locally and persists the interrupted checkpoint', async (t) => {
  const f = await fixture(t)
  await f.store.start(f.record)
  await f.store.charge(f.record, 'repair', 'Interrupted invocation', 'T1:AC1')
  f.record.state = f.state
  await f.store.write(f.record)
  const unavailable = async (): Promise<never> => {
    throw new Error('Unexpected agent work')
  }
  const passthrough = async (state: EpicDomainState) => state
  const mocked: EpicServices = {
    ctx: {} as never,
    now: realClock.now,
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
    implement: async () => new Promise<EpicDomainState>(() => undefined),
    verifyTask: unavailable,
    finalizeTask: unavailable,
    taskDecision: unavailable,
    serve: () => () => undefined,
    browserSmoke: unavailable,
    checks: unavailable,
    review: unavailable,
    reviseTask: unavailable,
    checkpointTask: unavailable,
    recordRecovery: unavailable,
    resumeRecovery: unavailable,
  }
  const actor = createActor(createEpicMachine(mocked), {
    input: { state: f.state },
  }).start()
  actor.send({ type: 'EPIC.START' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  actor.send({ type: 'PLAN.APPROVE' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  actor.send({ type: 'TASK.APPROVE' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(actor.getSnapshot().value, 'taskExecution')
  const snapshot = actor.getPersistedSnapshot()
  actor.stop()
  const metadata = {
    epicId: f.state.epicId,
    createdAt: realClock.now(),
    updatedAt: realClock.now(),
  }
  const configuration = await resolveEpicConfiguration(f.root)
  const context = {
    ui: { notify: () => undefined, setStatus: () => undefined },
  } as never
  const runtime = await createEpicRuntime(
    f.state,
    metadata,
    context,
    realClock,
    timer,
    configuration,
    snapshot
  )
  try {
    assert.equal(runtime.boundary().stage, 'awaiting_task_review')
    const report = (await f.store.read()).report
    assert.ok(report)
    assert.match(report.problems.join(' '), /Task interrupted/)
    assert.equal(report.usage.repairs, 1)
    const envelope = await loadActiveEpic(f.root)
    const reopened = await createEpicRuntime(
      runtime.domain(),
      metadata,
      context,
      realClock,
      timer,
      configuration,
      envelope.snapshot
    )
    try {
      assert.equal(reopened.boundary().stage, 'awaiting_task_review')
      assert.equal((await f.store.read()).report?.id, report.id)
    } finally {
      reopened.stop()
    }
    await runtime.dispatchAndSettle({ type: 'EPIC.RESUME' }, undefined)
    assert.equal(
      (await f.store.read()).invocations.filter((i) => i.kind === 'repair')
        .length,
      1
    )
    assert.equal(
      await fs.readFile(path.join(f.root, 'candidate.txt'), 'utf8'),
      'good'
    )
  } finally {
    runtime.stop()
  }
})

async function availablePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  )
  return address.port
}

test('real browser: verifier corrects a CSS probe without spending an implementation repair', async (t) => {
  const f = await fixture(t, 0)
  const port = await availablePort()
  const fixtures = path.resolve('tests/fixtures')
  await fs.writeFile(path.join(f.root, 'counter.html'), '<main style="margin: 0">Layout</main>')
  const state = {
    ...f.state,
    devServer: {
      command: process.execPath,
      args: [path.join(fixtures, 'acceptance-server.mjs'), String(port)],
      url: `http://127.0.0.1:${port}/`,
      readySelector: 'main',
    },
  }
  const obligation = {
    id: 'layout',
    criterionId: 'T1:AC1',
    expected: 'The main element has no margin.\nMeasure each computed side in CSS pixels.\nPass when all four equal zero.',
    method: 'agent_browser' as const,
  }
  f.record.plan = { ...f.plan, obligations: [obligation] }
  await f.store.write(f.record)
  const attempts: BrowserProbe[] = []
  f.dependencies.explore = async (_current, plan, operation) => {
    assert.deepEqual(plan.obligations, [obligation])
    assert.ok(operation.bridge)
    for (const step of [
      { action: 'inspect', expression: "getComputedStyle(document.querySelector('main')).margin === '0'" },
      { action: 'observe', expression: "getComputedStyle(document.querySelector('main')).margin" },
      { action: 'inspect', expression: "['marginTop', 'marginRight', 'marginBottom', 'marginLeft'].every(side => getComputedStyle(document.querySelector('main'))[side] === '0px')" },
    ]) {
      const response: Response = await fetch(operation.bridge.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${operation.bridge.token}` },
        body: JSON.stringify({ obligationId: obligation.id, steps: [step] }),
      })
      assert.equal(response.status, 200)
      attempts.push((await response.json() as BrowserProbeResponse).probe)
    }
    const response = await fetch(new URL('/conclude', operation.bridge.url), {
      method: 'POST', headers: { authorization: `Bearer ${operation.bridge.token}` },
      body: JSON.stringify({ obligationId: obligation.id, conclusion: {
        obligationId: obligation.id, outcome: 'pass', basis: 'observations',
        evidenceIds: [attempts[2].observations[0].id],
        explanation: 'All four computed margin sides are zero pixels.', limitations: [],
        observations: [{ target: 'main', targetIdentity: 'main element computed styles', evidenceId: attempts[2].observations[0].id, property: 'all margin sides equal zero', value: 'true' }],
        selfCheck: { alternativeExplanation: 'A shorthand margin could hide nonzero sides.', counterEvidence: 'All four sides were checked individually.', wouldPassIfBroken: false, reasoning: 'Any nonzero side would fail the recorded assertion.' },
      } }),
    })
    assert.equal(response.status, 200, await response.text())
  }
  const interrupted = new AbortController()
  const paused = await runTaskVerification(state, interrupted.signal, {
    ...f.dependencies,
    review: async () => {
      interrupted.abort(new Error('Deadline interrupted review'))
      throw interrupted.signal.reason
    },
  })
  const before = await f.store.read()
  assert.equal(before.report?.cycle?.activity?.semantic_review, 'interrupted')
  await runTaskVerification(paused, new AbortController().signal, f.dependencies)
  const after = await f.store.read()
  assert.equal(after.report?.cycle?.activity?.observations, 'reused')
  assert.equal(after.plan?.obligations[0].expected, obligation.expected)
  const cycle = after.report?.cycle
  assert.ok(cycle)
  assert.equal(cycle.evidence[0].expected, obligation.expected)
  const summary = summarizeVerificationCycle(cycle)
  assert.deepEqual(summary.approvedObligations, [obligation])
  assert.deepEqual(summary.probes?.map(p => p.steps), attempts.map(p => p.steps))
  const instructions = browserEvidenceReviewInstructions(cycle, 'focused')
  assert.match(instructions, /coordinate frame.*probe steps/)
  assert.match(instructions, /Optional, uncited images or video/)
  assert.match(instructions, /Review these obligations: layout/)
  assert.match(instructions, /Return caseInspections: \[\]/)
  assert.equal(after.report?.cycle?.activity?.semantic_review, 'fresh')
  assert.equal(after.report?.cycle?.identity, before.report?.cycle?.identity)
  assert.deepEqual(attempts.map(p => p.observations[0]?.passed), [false, undefined, true])
  assert.equal(attempts[1]?.observations[0]?.value, '0px')
  for (const probe of attempts) {
    const artifact = JSON.parse(await fs.readFile(probe.artifact, 'utf8'))
    assert.equal(artifact.id, probe.id)
  }
  const record = await f.store.read()
  assert.equal(record.report?.readiness, 'verified')
  assert.equal(record.cycles.length, 1)
  assert.equal(record.report?.usage.repairs, 0)
  assert.equal(record.cycles[0]?.evidence[0]?.outcome, 'pass')
  assert.equal(record.cycles[0]?.probes?.length, 3)
  assert.deepEqual(f.calls, ['fast', 'full', 'review'])
})

test('real browser: smoke misses interaction defect, acceptance repairs it, and bridge contexts remain isolated', async (t) => {
  const f = await fixture(t)
  const port = await availablePort()
  const fixtures = path.resolve('tests/fixtures')
  await fs.copyFile(
    path.join(fixtures, 'counter-faulty.html'),
    path.join(f.root, 'counter.html')
  )
  const state = {
    ...f.state,
    devServer: {
      command: process.execPath,
      args: [path.join(fixtures, 'acceptance-server.mjs'), String(port)],
      url: `http://127.0.0.1:${port}/`,
      readySelector: 'main',
    },
  }
  assert.ok(state.tasks)
  const firstTask = state.tasks[0]
  assert.ok(firstTask)
  state.tasks[0] = { ...firstTask, requiredChecks: ['browser-smoke'] }
  const obligation = {
    id: 'counter',
    criterionId: 'T1:AC1',
    expected: 'Counter increments once',
    method: 'automated' as const,
    steps: [
      { action: 'click' as const, selector: '#increment', value: '' },
      { action: 'text' as const, selector: '#count', value: '1' },
    ],
  }
  f.record.plan = {
    ...f.plan,
    obligations: [
      obligation,
      {
        id: 'listener',
        criterionId: 'T1:AC1',
        method: 'source_review',
        expected: 'The increment button has a click listener.',
        question: 'Trace the button to the listener registration.',
      },
      {
        id: 'mount',
        criterionId: 'T1:AC1',
        method: 'static',
        expected: 'The counter has an output.',
        execution: {
          kind: 'node',
          source: `const html=fs.readFileSync("counter.html","utf8"); return {passed:html.includes("<output"),observation:"output index "+html.indexOf("<output")}`,
        },
      },
    ],
  }
  f.dependencies.reviewSource = async () => ({
    results: [
      {
        obligationId: 'listener',
        outcome: 'pass',
        explanation: 'The click listener is attached to #increment.',
        references: [{ path: 'counter.html', startLine: 3, endLine: 5 }],
      },
    ],
  })
  const mixed = f.record.plan
  await prepareAcceptancePlan(state, {
    clock: realClock,
    retryLimit: 0,
    repairLimit: 1,
    initialize: async () => ({ ...f.record, plan: undefined }),
    write: (record) => f.store.write(record),
    persistPlan: async (plan) => {
      const file = path.join(path.dirname(f.store.file), 'approved.json')
      await fs.writeFile(file, JSON.stringify(plan))
      return file
    },
    event: async () => undefined,
    run: async () => ({
      role: 'verification-planner',
      exitCode: 0,
      stdoutLogPath: 'fixture',
      output: '',
      stderr: '',
      acceptancePlan: {
        plan: mixed,
        submissions: [{ callId: '1', accepted: true, issues: [] }],
        exhausted: false,
      },
    }),
    review: async (_prompt, _id, scope) => ({
      role: 'verification-plan-reviewer',
      exitCode: 0,
      stdoutLogPath: 'fixture',
      output: '',
      stderr: '',
      submission: {
        kind: 'acceptance_plan_review',
        value: {
          approved: true,
          summary: 'Implementation trace and browser behavior covered.',
          inspectedObligationIds: scope.ids,
          findings: [],
          reconciliation: [],
        },
      },
    }),
  })
  const checks = f.dependencies.checks
  f.dependencies.checks = async (...args) => {
    const checked = await checks(...args)
    checked.result.passed = false
    return checked
  }
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const blocked = await f.store.read()
  assert.equal(blocked.cycles[0].completed, false)
  assert.deepEqual(blocked.cycles[0].evidence.map(e => e.outcome), ['fail', 'pass', 'pass'])
  assert.deepEqual(f.calls.splice(0), ['fast', 'full'])
  f.dependencies.checks = checks
  f.dependencies.repair = async (current) => {
    assert.equal((await f.store.read()).invocations.at(-1)?.kind, 'repair')
    f.calls.push('repair')
    await fs.copyFile(
      path.join(fixtures, 'counter.html'),
      path.join(f.root, 'counter.html')
    )
    return current
  }
  const verified = await runTaskVerification(
    state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  assert.equal(
    record.report?.readiness,
    'verified',
    JSON.stringify(record.report?.problems)
  )
  assert.equal(record.cycles[0]?.smoke?.passed, true)
  assert.deepEqual(record.cycles.map(c => c.evidence.map(e => e.outcome)), [
    ['fail', 'pass', 'pass'],
    ['pass', 'pass', 'pass'],
    ['pass', 'pass', 'pass'],
  ])
  assert.match(record.cycles[0]?.evidence[0]?.actual ?? '', /Counter interaction defect/)
  assert.deepEqual(f.calls, ['fast', 'full', 'review', 'repair', 'fast', 'full', 'fast', 'full', 'review'])
  const report = record.report
  assert.ok(report)
  const operation: VerificationOperation = {
    signal: new AbortController().signal,
    remainingMs: () => 10_000,
  }
  const browser = await BrowserExecution.open({
    state: verified,
    operation,
    executablePath: undefined,
    maxOutputBytes: 5000,
    artifactRoot: path.dirname(f.store.file),
    identity: report.identity,
    attempt: 3,
    nowMs: () => Date.now(),
  })
  const plan = {
    ...f.record.plan,
    obligations: [{ ...obligation, method: 'agent_browser' as const }],
  }
  const conclusions: AcceptanceEvidence[] = []
  const bridge = await openBrowserBridge(browser, plan, {
    invocationId: 'test-invocation',
    probes: [],
    limits: f.dependencies.browserProbeLimits,
    async persistConclusion(result) { conclusions.push(result) },
  })
  try {
    assert.equal(
      (await fetch(bridge.url, { method: 'POST', body: '{}' })).status,
      403
    )
    const unknown = await fetch(new URL('/conclude', bridge.url), {
      method: 'POST',
      headers: { authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ obligationId: 'missing' }),
    })
    assert.equal(unknown.status, 400)
    assert.match(await unknown.text(), /Unknown browser obligation missing.*counter/)
    for (let i = 0; i < 2; i++) {
      const response = await fetch(bridge.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${bridge.token}` },
        body: JSON.stringify({
          obligationId: 'counter',
          steps: obligation.steps,
        }),
      })
      assert.equal(response.status, 200)
      const probe = (await response.json() as BrowserProbeResponse).probe
      assert.equal(probe.observations[0]?.value, '1')
      const concluded = await fetch(new URL('/conclude', bridge.url), {
        method: 'POST', headers: { authorization: `Bearer ${bridge.token}` },
        body: JSON.stringify({ obligationId: 'counter', conclusion: {
          obligationId: 'counter', outcome: 'pass', basis: 'observations',
          evidenceIds: [probe.observations[0].id], explanation: 'One real click produced count 1 from a fresh page.', limitations: [],
          observations: [{ target: 'counter', targetIdentity: 'fresh page counter output', evidenceId: probe.observations[0].id, property: 'count after click', value: '1' }],
          selfCheck: { alternativeExplanation: 'Count may start at 1.', counterEvidence: 'Fresh page initializes to 0 before the real click.', wouldPassIfBroken: false, reasoning: 'A broken click would leave count at 0.' },
        } }),
      })
      assert.equal(concluded.status, 200)
      const observed = await concluded.json() as AcceptanceEvidence
      assert.deepEqual(conclusions[i], observed)
      const validated = await validateAcceptanceEvidence(
        [observed],
        plan,
        report.identity,
        3,
        path.dirname(f.store.file)
      )
      assert.deepEqual(validated.problems, [])
    }
    const named = await fetch(bridge.url, {
      method: 'POST', headers: { authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ obligationId: 'counter', steps: [
        { action: 'observe', expression: '({width: innerWidth})',
          measurement: { target: 'viewport', targetIdentity: 'window', keys: ['width'] } },
      ] }),
    })
    const body = await named.json() as BrowserProbeResponse
    assert.equal(body.coverage?.complete, true, JSON.stringify(body))
    const automatic = await fetch(new URL('/conclude', bridge.url), {
      method: 'POST', headers: { authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({ obligationId: 'counter', conclusion: {
        obligationId: 'counter', outcome: 'inconclusive', gap: 'not_attempted',
        explanation: 'Only measured initial viewport.', limitations: ['No interaction'],
        selfCheck: conclusions[0].conclusion?.selfCheck,
      } }),
    })
    const recorded = await automatic.json() as AcceptanceEvidence
    assert.equal(automatic.status, 200, JSON.stringify(recorded))
    assert.deepEqual(recorded.conclusion?.evidenceIds, [body.probe.observations[0].id])
    assert.equal(recorded.conclusion?.observations[0].value, '1280')
  } finally {
    await bridge.close()
    await browser.close()
  }
  await assert.rejects(fetch(bridge.url), /fetch failed/)
  const updated = await f.store.read()
  const width = { ...plan.obligations[0], id: 'width', expected: 'Viewport width is 1280' }
  updated.plan = { ...plan, version: 2, obligations: [width, ...plan.obligations] }
  await f.store.write(updated)
  const explorations: string[][] = []
  const invocationIds: string[] = []
  f.dependencies.explore = async (_state, selected, operation, errors) => {
    explorations.push(selected.obligations.map(o => o.id))
    assert.ok(operation.bridge)
    const { invocationId, url, token } = operation.bridge
    invocationIds.push(invocationId)
    const headers = { authorization: `Bearer ${token}` }
    const measureWidth = () => fetch(url, { method: 'POST', headers, body: JSON.stringify({
      obligationId: width.id, steps: [{ action: 'observe', expression: 'innerWidth',
        measurement: { target: 'viewport', targetIdentity: 'window', keys: ['width'] } }],
    }) })
    if (explorations.length === 1) {
      assert.equal((await measureWidth()).status, 200)
      const submitted = await fetch(new URL('/conclude', url), {
        method: 'POST', headers, body: JSON.stringify({ obligationId: width.id, conclusion: {
          obligationId: width.id, outcome: 'pass', explanation: 'The viewport is 1280 CSS pixels wide.',
          limitations: [], selfCheck: { alternativeExplanation: 'Physical pixels differ.',
            counterEvidence: 'Measured innerWidth.', wouldPassIfBroken: false, reasoning: 'Direct CSS viewport reading.' },
        } }),
      })
      assert.equal(submitted.status, 200, await submitted.text())
      return
    }
    assert.deepEqual(errors, ['counter: missing valid evidence.'])
    assert.equal((await measureWidth()).status, 400)
    const previousUrl = process.env.PI_EPIC_BROWSER_URL
    const previousToken = process.env.PI_EPIC_BROWSER_TOKEN
    process.env.PI_EPIC_BROWSER_URL = operation.bridge.url
    process.env.PI_EPIC_BROWSER_TOKEN = operation.bridge.token
    const tools = new Map<string, ToolDefinition>()
    try {
      verifierTools({ registerTool: tool => { tools.set(tool.name, tool as unknown as ToolDefinition) } } as ExtensionAPI)
      const verify = tools.get('browser_verify')
      const conclude = tools.get('browser_conclude')
      assert.ok(verify && conclude)
      const ctx = { model: { input: ['text', 'image'] } } as never
      const result = await verify.execute('verification-tool', {
        obligationId: 'counter',
        steps: [...obligation.steps, {
          action: 'observe', expression: "Number(document.querySelector('#count').textContent)",
          measurement: { target: 'counter', targetIdentity: '#count', keys: ['count'] },
        }],
      } as never, operation.signal, undefined, ctx)
      const probe = result.details as ReturnType<typeof probeOutput>['details']
      assert.ok(probe.observations)
      assert.doesNotMatch(JSON.stringify(result.details), /invocationId|identity|artifact|trace|"steps"|\.webm/)
      await assert.rejects(conclude.execute('invalid', {
        obligationId: 'counter', outcome: 'pass', explanation: '', limitations: [],
        selfCheck: { alternativeExplanation: '', counterEvidence: '', reasoning: '', wouldPassIfBroken: true },
      } as never, operation.signal, undefined, ctx), error => {
        assert.ok(error instanceof Error)
        const rejected = JSON.parse(error.message) as { accepted: boolean; issues: { code: string }[] }
        assert.equal(rejected.accepted, false)
        assert.deepEqual(rejected.issues.map(issue => issue.code),
          ['MISSING_EXPLANATION', 'INVALID_SELF_CHECK', 'NON_DISCRIMINATING_PROBE'])
        return true
      })
      const conclusion = await conclude.execute('automatic', {
        obligationId: 'counter', outcome: 'pass',
        explanation: 'Click increments count to 1 on a fresh page.', limitations: [],
        selfCheck: { alternativeExplanation: 'Count may start at 1.', counterEvidence: 'Fresh page initializes to 0 before the real click.', wouldPassIfBroken: false, reasoning: 'A broken click would leave count at 0.' },
      } as never, operation.signal, undefined, ctx)
      assert.deepEqual(conclusion.details, { accepted: true, obligationId: 'counter', outcome: 'pass' })
      assert.deepEqual(conclusion.content, [{type: 'text', text: JSON.stringify(conclusion.details)}])
    } finally {
      if (previousUrl === undefined) delete process.env.PI_EPIC_BROWSER_URL
      else process.env.PI_EPIC_BROWSER_URL = previousUrl
      if (previousToken === undefined) delete process.env.PI_EPIC_BROWSER_TOKEN
      else process.env.PI_EPIC_BROWSER_TOKEN = previousToken
    }
  }
  await runTaskVerification(
    verified,
    new AbortController().signal,
    f.dependencies
  )
  const agentVerified = await f.store.read()
  assert.deepEqual(explorations, [['width', 'counter'], ['counter']])
  assert.notEqual(invocationIds[0], invocationIds[1])
  const combined = agentVerified.cycles.at(-1)
  assert.deepEqual(combined?.evidence.map(e => e.conclusion?.invocationId), invocationIds)
  assert.deepEqual(combined?.probes?.map(p => p.obligationId), ['width', 'counter'])
  const saved = combined?.evidence[1].conclusion
  assert.deepEqual(saved?.evidenceIds, [combined?.probes?.[1].observations.at(-1)?.id])
  assert.equal(saved?.observations[0].value, '1')
  assert.equal(saved?.basis, 'observations')
  assert.equal(agentVerified.report?.readiness, 'verified')
  assert.equal(
    agentVerified.invocations.filter((i) => i.kind === 'repair').length,
    1
  )
  assert.equal(
    agentVerified.invocations.filter((i) => i.kind === 'infrastructure').length,
    1
  )
})

test('real browser: live canvas images, video frame extraction and explicit conclusions', async t => {
  const f = await fixture(t, 0)
  const port = await availablePort()
  await fs.writeFile(path.join(f.root, 'counter.html'), `
    <main><canvas width="160" height="100" tabindex="0"></canvas></main>
    <script>
      window.x = 20; const canvas = document.querySelector('canvas');
      const context = canvas.getContext('2d');
      function draw() { context.fillStyle = '#101020'; context.fillRect(0, 0, 160, 100);
        context.fillStyle = '#ff0000'; context.fillRect(window.x, 60, 20, 10); }
      document.addEventListener('keydown', e => { if(e.key === 'ArrowRight') { window.x += 30; draw(); } }); draw();
    </script>`)
  const state = { ...f.state, devServer: { command: process.execPath,
    args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)], url: `http://127.0.0.1:${port}/`, readySelector: 'canvas' } }
  const obligation = { id: 'paddle', criterionId: 'T1:AC1', expected: 'Right moves the red paddle right', method: 'agent_browser' as const }
  f.record.plan = { ...f.plan, obligations: [obligation] }
  await f.store.write(f.record)
  f.dependencies.explore = async (_state, _plan, operation) => {
    assert.ok(operation.bridge)
    const oldUrl = process.env.PI_EPIC_BROWSER_URL, oldToken = process.env.PI_EPIC_BROWSER_TOKEN
    process.env.PI_EPIC_BROWSER_URL = operation.bridge.url
    process.env.PI_EPIC_BROWSER_TOKEN = operation.bridge.token
    const tools = new Map<string, ToolDefinition>()
    try {
      verifierTools({ registerTool: tool => { tools.set(tool.name, tool as unknown as ToolDefinition) } } as ExtensionAPI)
      const verify = tools.get('browser_verify'), conclude = tools.get('browser_conclude_explicit')
      const videoFrames = tools.get('browser_video_frames')
      assert.ok(verify && conclude && videoFrames)
      const ctx = { model: { input: ['text', 'image'] } } as never
      const result = await verify.execute('probe', { obligationId: 'paddle', steps: [
        { action: 'observe', expression: 'window.x' },
        { action: 'capture', selector: 'canvas', count: 1, intervalMs: 0 },
        { action: 'wait', durationMs: 200 },
        { action: 'key_down', key: 'ArrowRight' }, { action: 'wait', durationMs: 30 }, { action: 'key_up', key: 'ArrowRight' },
        { action: 'observe', expression: 'window.x' },
        { action: 'capture', selector: 'canvas', count: 2, intervalMs: 40 },
        { action: 'wait', durationMs: 200 },
      ] } as never, operation.signal, undefined, ctx)
      const probe = result.details as ReturnType<typeof probeOutput>['details']
      assert.ok(probe.observations)
      assert.doesNotMatch(JSON.stringify(result.details), /invocationId|identity|artifact|trace|"steps"|\.webm/)
      assert.deepEqual(probe.probeErrors, [])
      assert.deepEqual(probe.observations.map(o => o.value), [20, 50])
      assert.equal(probe.images.length, 3)
      assert.ok(probe.images.every(i => i.width === 160 && i.height === 100 && i.selector === 'canvas'))
      assert.ok(probe.images[2].offsetMs > probe.images[1].offsetMs)
      const images = result.content.filter(c => c.type === 'image')
      assert.equal(images.length, 3)
      assert.ok(images.every(i => Buffer.from(i.data, 'base64').subarray(1, 4).toString() === 'PNG'))
      assert.notEqual(images[0].data, images[1].data)
      assert.ok(!JSON.stringify(result.details).includes(images[0].data))
      assert.ok(probe.video, JSON.stringify(probe.probeErrors))
      assert.ok(probe.video.durationMs > 400)
      assert.equal(probe.video.width, 1280)
      assert.equal(probe.video.stepTimings.length, 9)
      const midpoint = ({ startOffsetMs, endOffsetMs }: typeof probe.video.stepTimings[number]) =>
        Math.floor((startOffsetMs + endOffsetMs) / 2)
      const before = midpoint(probe.video.stepTimings[2])
      const after = midpoint(probe.video.stepTimings[8])
      const extract = (probeId: string, offsetsMs: number[]) => videoFrames.execute(
        'frames', { obligationId: 'paddle', probeId, offsetsMs } as never, operation.signal, undefined, ctx
      )
      await assert.rejects(extract('other-probe', [0]), /this obligation and invocation/)
      await assert.rejects(extract(probe.probeId, [Math.ceil(probe.video.durationMs)]), /excluding/)
      const extracted = await extract(probe.probeId, [after, before])
      const videoImages = extracted.content.filter(c => c.type === 'image')
      assert.equal(videoImages.length, 2)
      assert.notEqual(videoImages[0].data, videoImages[1].data)
      const recordedFrames = (extracted.details as typeof probe).images
      assert.equal(recordedFrames[0].id, probe.probeId + '.img4')
      assert.equal(recordedFrames[1].id, probe.probeId + '.img5')
      assert.doesNotMatch(JSON.stringify(extracted.details), /stepTimings|observations|artifact/)
      assert.deepEqual(recordedFrames.map(i => i.offsetMs), [before, after])
      assert.ok(recordedFrames.every(i => i.width === 1280 && i.height === 720))
      // Repeating a probe repeats setup on a fresh page: the old x=50 is gone.
      const fresh = await verify.execute('fresh', { obligationId: 'paddle', steps: [
        { action: 'observe', expression: 'window.x' }, { action: 'capture', count: 1, intervalMs: 0 },
      ] } as never, operation.signal, undefined, ctx)
      const freshProbe = fresh.details as typeof probe
      assert.ok(freshProbe.observations)
      assert.notEqual(freshProbe.probeId, probe.probeId)
      assert.equal(freshProbe.observations[0].value, 20)
      assert.equal(freshProbe.images[0].selector, undefined)
      assert.equal(freshProbe.images[0].width, 1280)
      // Images and measured motion belong to the earlier single execution, still available by evidence ID.
      const conclusion = await conclude.execute('conclude', {
        obligationId: 'paddle', outcome: 'pass', basis: 'motion',
        evidenceIds: [...probe.observations.map(o => o.id), ...recordedFrames.map(i => i.id)],
        explanation: 'The real ArrowRight input moved x from 20 to 50, confirmed by the red paddle shifting right in the captured canvas.',
        temporalComparison: 'Before and after input on the same fresh page, x increased by 30 and the red paddle moved right.', limitations: [],
        observations: [
          ...probe.observations.map(o => ({ target: 'paddle', targetIdentity: 'red rectangle in canvas; window.x', evidenceId: o.id, property: 'x', value: `${o.value} canvas pixels` })),
          ...recordedFrames.map((i, n) => ({ target: 'paddle', targetIdentity: 'red rectangle in canvas; window.x', evidenceId: i.id, property: 'x', value: `${n === 0 ? 20 : 50} canvas pixels` })),
        ],
        selfCheck: { alternativeExplanation: 'A different canvas object could move.', counterEvidence: 'The red paddle and its state coordinate both move from 20 to 50.', wouldPassIfBroken: false, reasoning: 'A stationary paddle would contradict both state and images.' },
      } as never, operation.signal, undefined, ctx)
      assert.deepEqual(conclusion.details, { accepted: true, obligationId: 'paddle', outcome: 'pass' })
    } finally {
      if (oldUrl === undefined) delete process.env.PI_EPIC_BROWSER_URL
      else process.env.PI_EPIC_BROWSER_URL = oldUrl
      if (oldToken === undefined) delete process.env.PI_EPIC_BROWSER_TOKEN
      else process.env.PI_EPIC_BROWSER_TOKEN = oldToken
    }
  }
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.report?.readiness, 'verified', JSON.stringify(record.report?.problems))
  assert.equal(record.cycles[0].probes?.length, 2)
  const original = record.cycles[0].probes?.[0]
  assert.ok(original?.video)
  const evidence = record.cycles[0].evidence[0]
  assert.ok(evidence.attachments?.includes(original.video.path))
  assert.deepEqual(evidence.conclusion?.evidenceIds, [
    ...original.observations.map(o => o.id), ...original.images.filter(i => i.videoFrame).map(i => i.id)
  ])
  const report = reviewReportMarkdown(record.report as NonNullable<typeof record.report>, '/run/reviews/acceptance.md')
  assert.match(report, /Temporal comparison/)
  assert.match(report, /Watch recording \(WebM\)/)
  assert.match(report, /in the recording \(cited\)/)
})

test('real browser: game mouse controls and simultaneous held keys deliver real input', async t => {
  const f = await fixture(t, 0)
  const port = await availablePort()
  await fs.writeFile(path.join(f.root, 'counter.html'), `
    <style>body { margin: 0 } canvas { position: absolute; left: 40px; top: 50px }</style>
    <canvas width="400" height="300" tabindex="0"></canvas>
    <script>
      window.events = []; window.held = []; window.combo = false; window.holdStarted = 0; window.holdElapsed = 0;
      const canvas = document.querySelector('canvas');
      canvas.addEventListener('contextmenu', e => e.preventDefault());
      for (const type of ['mousedown', 'mouseup', 'mousemove', 'click', 'auxclick'])
        canvas.addEventListener(type, e => window.events.push([type, e.clientX, e.clientY, e.button, e.buttons]));
      document.addEventListener('keydown', e => {
        window.held.push(e.code);
        if (window.held.includes('ArrowRight') && window.held.includes('Space')) {
          window.combo = true; window.holdStarted = performance.now();
        }
      });
      document.addEventListener('keyup', e => {
        if (e.code === 'Space') window.holdElapsed = performance.now() - window.holdStarted;
        window.held = window.held.filter(key => key !== e.code);
      });
    </script>`)
  const operation = { signal: new AbortController().signal, remainingMs: () => 5000 }
  const browser = await BrowserExecution.open({ state: { ...f.state, devServer: {
    command: process.execPath, args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
    url: `http://127.0.0.1:${port}/`, readySelector: 'canvas',
  } }, operation, executablePath: undefined, maxOutputBytes: 5000,
    artifactRoot: path.dirname(f.store.file), identity: 'game-input-cycle', attempt: 1, nowMs: () => Date.now() })
  const obligation = { id: 'game-input', criterionId: 'T1:AC1', expected: 'Game receives mouse and simultaneous keyboard input', method: 'agent_browser' as const }
  try {
    const probe = await browser.probe(obligation, [
      { action: 'click_at', x: 80, y: 90, button: 'left' },
      { action: 'hold', keys: ['ArrowRight', 'Space'], durationMs: 30 },
      { action: 'observe', expression: '({ combo: window.combo, held: window.held, elapsed: window.holdElapsed >= 20 })' },
      { action: 'fixture', expression: 'window.events = []' },
      { action: 'pointer', x: 100, y: 110 },
      { action: 'mouse_down', button: 'left' },
      { action: 'pointer', x: 140, y: 150 },
      { action: 'mouse_up', button: 'left' },
      { action: 'click_at', x: 160, y: 170, button: 'right' },
      { action: 'click_at', x: 180, y: 190, button: 'middle' },
      { action: 'observe', expression: 'window.events' },
    ], 'game-input-invocation', f.dependencies.browserProbeLimits, t.signal)
    assert.deepEqual(probe.probeErrors, [])
    assert.deepEqual(probe.runtimeErrors, [])
    assert.deepEqual(probe.observations[0].value, { combo: true, held: [], elapsed: true })
    const events = probe.observations.at(-1)?.value as unknown[][]
    assert.ok(events.some(e => JSON.stringify(e) === JSON.stringify(['mousedown', 100, 110, 0, 1])))
    assert.ok(events.some(e => e[0] === 'mousemove' && e[1] === 140 && e[2] === 150 && e[4] === 1))
    assert.ok(events.some(e => JSON.stringify(e) === JSON.stringify(['mouseup', 140, 150, 0, 0])))
    assert.ok(events.some(e => JSON.stringify(e) === JSON.stringify(['auxclick', 160, 170, 2, 0])))
    assert.ok(events.some(e => JSON.stringify(e) === JSON.stringify(['auxclick', 180, 190, 1, 0])))
    const artifact = JSON.parse(await fs.readFile(probe.artifact, 'utf8')) as BrowserProbe
    assert.deepEqual(artifact.steps, probe.steps)
  } finally { await browser.close() }
})

test('real browser: resize and custom Playwright steps retain measurements and isolate pages', async t => {
  const f = await fixture(t, 0)
  const port = await availablePort()
  await fs.writeFile(path.join(f.root, 'counter.html'), `
    <style>
      body { margin: 0; height: 100vh; display: grid; place-items: center; }
      canvas { width: min(100vw, calc(100vh * 4 / 3)); height: auto; }
      input { position: fixed; top: 0; left: 0; }
    </style>
    <canvas id="game-container" width="800" height="600"></canvas><input type="checkbox" aria-label="Enabled">`)
  const operation = { signal: new AbortController().signal, remainingMs: () => 5000 }
  const browser = await BrowserExecution.open({ state: { ...f.state, devServer: {
    command: process.execPath, args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
    url: `http://127.0.0.1:${port}/`, readySelector: 'canvas',
  } }, operation, executablePath: undefined, maxOutputBytes: 5000,
    artifactRoot: path.dirname(f.store.file), identity: 'resize-cycle', attempt: 1, nowMs: () => Date.now() })
  const obligation = { id: 'resize', criterionId: 'T1:AC1', expected: 'Canvas stays centered and proportional after resize', method: 'agent_browser' as const }
  const measure = `(() => {
    const c = document.querySelector('canvas'), r = c.getBoundingClientRect();
    return { viewport: [innerWidth, innerHeight], intrinsic: [c.width, c.height],
      bounds: [r.x, r.y, r.width, r.height] };
  })()`
  try {
    const probe = await browser.probe(obligation, [
      { action: 'observe', expression: measure },
      { action: 'resize', width: 900, height: 900 },
      { action: 'observe', expression: measure },
      { action: 'resize', width: 600, height: 900 },
      { action: 'observe', expression: measure },
      { action: 'resize', width: 1280, height: 720 },
      { action: 'observe', expression: measure },
      { action: 'playwright', code: `
        await page.getByRole('checkbox', { name: 'Enabled' }).check({ timeout: timeoutMs });
        return { checked: await page.getByRole('checkbox').isChecked(), budgetPositive: timeoutMs > 0 };
      ` },
      { action: 'observe', expression: "document.querySelector('input').checked" },
      { action: 'capture', count: 1, intervalMs: 0 },
    ], 'resize-invocation', f.dependencies.browserProbeLimits, t.signal)
    assert.deepEqual(probe.probeErrors, [])
    assert.deepEqual(probe.runtimeErrors, [])
    assert.deepEqual(probe.observations.map(o => o.value), [
      { viewport: [1280, 720], intrinsic: [800, 600], bounds: [160, 0, 960, 720] },
      { before: { width: 1280, height: 720 }, after: { width: 900, height: 900 } },
      { viewport: [900, 900], intrinsic: [800, 600], bounds: [0, 112.5, 900, 675] },
      { before: { width: 900, height: 900 }, after: { width: 600, height: 900 } },
      { viewport: [600, 900], intrinsic: [800, 600], bounds: [0, 225, 600, 450] },
      { before: { width: 600, height: 900 }, after: { width: 1280, height: 720 } },
      { viewport: [1280, 720], intrinsic: [800, 600], bounds: [160, 0, 960, 720] },
      { checked: true, budgetPositive: true }, true,
    ])
    assert.ok(probe.observations.every(o => o.id && o.timestamp))
    assert.equal(probe.images.length, 1)
    const artifact = JSON.parse(await fs.readFile(probe.artifact, 'utf8')) as BrowserProbe
    assert.deepEqual(artifact.steps, probe.steps)
    assert.deepEqual(artifact.observations, probe.observations)
    const examples = await browser.probe(obligation, [
      browserActionContracts.playwright.example,
      browserActionContracts.inspect.example,
      { action: 'inspect', expression: '1' },
    ], 'resize-invocation', f.dependencies.browserProbeLimits, t.signal)
    assert.deepEqual(examples.observations.map(o => o.value), [{ width: 1280 }, true, 1])
    assert.equal(examples.observations[1].passed, true)
    assert.equal(examples.observations[2].passed, false)
    const fresh = await browser.probe({
      ...obligation,
      viewportBounds: {
        viewports: [{ width: 360, height: 640 }], readiness: 'Canvas mounted',
        stabilization: 'Two frames', observationMs: 20, tolerancePx: 1, temporaryOverflow: 'allowed',
      },
    }, [
      { action: 'observe', expression: "document.querySelector('input').checked" },
      { action: 'resize', width: 360, height: 640 },
      { action: 'observe', expression: '({overflowPx: 50})' },
      { action: 'playwright', code: 'await page.setViewportSize({width:900,height:900}); return true' },
      { action: 'observe', expression: '({overflowPx: 0})' },
    ], 'resize-invocation', f.dependencies.browserProbeLimits, t.signal)
    assert.equal(fresh.observations[0].value, false)
    assert.deepEqual(fresh.observations[2].viewport, { width: 360, height: 640 })
    assert.deepEqual(fresh.observations[4].viewport, { width: 900, height: 900 })
    const artifactRoot = path.dirname(f.store.file)
    const before = await fs.readdir(artifactRoot)
    await assert.rejects(
      browser.probe(obligation, [
        { action: 'observe', expression: 'true' },
        { action: 'playwright', code: 'return await page.getByRole(' },
      ], 'resize-invocation', f.dependencies.browserProbeLimits, t.signal),
      /steps\[1\]\.code: Unexpected token/
    )
    assert.deepEqual(await fs.readdir(artifactRoot), before)
    for (const [code, error] of [
      ['return [1].map(() => document.title)', /document is not defined/],
      ['throw new Error("custom probe failed")', /custom probe failed/],
      ['await page.title();', /must return JSON-serializable/],
      ['const value = {}; value.self = value; return value;', /circular/i],
    ] as const) {
      const failed = await browser.probe(obligation, [
        { action: 'playwright', code }, { action: 'observe', expression: 'true' },
      ], 'resize-invocation', f.dependencies.browserProbeLimits, t.signal)
      assert.match(failed.probeErrors.join('\n'), error)
      assert.equal(failed.observations.length, 0)
      assert.equal(browser.browser.contexts().length, 0)
    }
  } finally { await browser.close() }
})

test('real browser: bridge bounds missing selectors, cancels disconnected probes and drains shutdown', { timeout: 20_000 }, async t => {
  const f = await fixture(t, 0)
  const port = await availablePort()
  await fs.writeFile(path.join(f.root, 'counter.html'), '<main>Ready</main>')
  const browser = await BrowserExecution.open({
    state: { ...f.state, devServer: {
      command: process.execPath, args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
      url: `http://127.0.0.1:${port}/`, readySelector: 'main',
    } },
    operation: { signal: new AbortController().signal, remainingMs: () => 60_000 },
    executablePath: undefined, maxOutputBytes: 5000,
    artifactRoot: path.dirname(f.store.file), identity: 'bridge-cycle', attempt: 1, nowMs: Date.now,
  })
  t.after(() => browser.close())
  const probes: BrowserProbe[] = []
  assert.ok(f.record.plan)
  const bridge = await openBrowserBridge(browser, {
    ...f.record.plan,
    obligations: [{ id: 'check', criterionId: 'T1:AC1', method: 'agent_browser', expected: 'Ready' }],
  }, {
    invocationId: 'bridge-test', probes,
    limits: { ...f.dependencies.browserProbeLimits, actionTimeoutMs: 1500 },
    async persistConclusion() { assert.fail('Unexpected conclusion') },
  })
  let closed = false
  t.after(async () => { if (!closed) await bridge.close() })
  const post = (step: BrowserStep, signal: AbortSignal) => fetch(bridge.url, {
    method: 'POST', headers: { authorization: `Bearer ${bridge.token}` },
    body: JSON.stringify({ obligationId: 'check', steps: [step] }), signal,
  })
  const missing = await post({ action: 'visible', selector: 'text=Missing', value: '' }, t.signal)
  assert.equal(missing.status, 200)
  assert.match(probes[0].probeErrors.join(' '), /timed out|Timeout/)
  assert.equal(browser.browser.contexts().length, 0)

  const start = async (controller: AbortController, waitForStep: boolean) => {
    const failed = assert.rejects(post({
      action: 'observe', expression: "location.hash = 'probing'; new Promise(() => {})",
    }, controller.signal), /abort|fetch failed/i)
    while (true) {
      const context = browser.browser.contexts()[0]
      if (context && (!waitForStep || context.pages()[0]?.url().endsWith('#probing'))) break
      t.signal.throwIfAborted()
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    return { failed }
  }
  const client = new AbortController()
  const first = await start(client, true)
  const busy = await post({ action: 'observe', expression: '1' }, t.signal)
  assert.equal(busy.status, 409)
  client.abort()
  await first.failed
  let retry: Response
  do {
    await new Promise(resolve => setTimeout(resolve, 20))
    retry = await post({ action: 'observe', expression: '42' }, t.signal)
  } while (retry.status === 409)
  assert.equal(retry.status, 200)
  assert.equal(probes.length, 2)
  assert.equal(probes[1].observations[0].value, 42)

  const last = await start(new AbortController(), false)
  await bridge.close()
  closed = true
  await last.failed
  assert.equal(browser.browser.contexts().length, 0)
  assert.equal(probes.length, 2)
  assert.ok(browser.browser.isConnected())
})

for (const step of [
  { action: 'observe', expression: 'new Promise(() => {})' },
  { action: 'playwright', code: 'return await new Promise(() => {});' },
] satisfies BrowserStep[]) {
  test(`real browser: deadline cancellation closes a never-resolving ${step.action} step`, async t => {
    const f = await fixture(t, 0)
    const port = await availablePort()
    await fs.writeFile(path.join(f.root, 'counter.html'), '<main>Ready</main>')
    const controller = new AbortController()
    const operation = { signal: controller.signal, remainingMs: () => { controller.signal.throwIfAborted(); return 5000 } }
    const browser = await BrowserExecution.open({ state: { ...f.state, devServer: {
      command: process.execPath, args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
      url: `http://127.0.0.1:${port}/`, readySelector: 'main',
    } }, operation, executablePath: undefined, maxOutputBytes: 5000,
      artifactRoot: path.dirname(f.store.file), identity: 'cancel-cycle', attempt: 1, nowMs: () => Date.now() })
    try {
      const timeout = setTimeout(() => controller.abort(new Error('Deadline exhausted')), 300)
      const probe = await browser.probe({ id: 'cancel', criterionId: 'T1:AC1', expected: 'Observe result', method: 'agent_browser' },
        [step], 'cancel-invocation', f.dependencies.browserProbeLimits, t.signal)
      clearTimeout(timeout)
      assert.ok(probe.probeErrors.length)
      assert.equal(browser.browser.contexts().length, 0)
      assert.equal((JSON.parse(await fs.readFile(probe.artifact, 'utf8')) as BrowserProbe).id, probe.id)
    } finally { await browser.close() }
  })
}

async function manualFixture(t: TestContext) {
  const f = await fixture(t, 0)
  assert.ok(f.state.tasks)
  f.state.tasks[0].manualReviewSteps = ['Inspect the field', 'Compare arrow and A/D paddle movement']
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const review = (await f.store.read()).manualReviews.at(-1)
  assert.ok(review)
  const update = (index: number, status: 'passed' | 'failed' | 'not_checked', observation = '') => decideTask(state, {
    kind: 'update_manual_review', identity: review.identity, reportId: review.reportId,
    itemId: review.items[index].id, status, observation, reason: 'Human review',
  }, realClock)
  return { ...f, state, review, update }
}

async function pendingFinalFixture(t: TestContext) {
  const f = await fixture(t, 3)
  f.record.plan = { ...f.plan, obligations: [{
    id: 'good', criterionId: 'T1:AC1', expected: 'Candidate is good',
    method: 'human_only', reason: 'Inspect the candidate manually.',
  }] }
  await f.store.write(f.record)
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.ok(record.report)
  record.schedule.finalRequired = true
  record.schedule.phase = 'targeted'
  record.schedule.queue = [{ id: 'T1:AC1', criterionId: 'T1:AC1', kind: 'criterion', action: 'repair', feedback: 'Observed defect' }]
  record.report.criteria[0].evidence[0].outcome = 'fail'
  record.cycles[0].evidence = structuredClone(record.report.criteria[0].evidence)
  record.report.readiness = 'issues_remaining'
  record.report.unresolved = ['good', 'problem:1', 'problem:2', 'check:full', 'verification:final_full']
  record.report.problems = ['Pending repair: T1:AC1. Internal queue details.', 'Final full verification remains incomplete.']
  assert.notEqual(record.pausedAt, undefined)
  record.deadline = record.pausedAt
  record.report.usage.remainingMs = 0
  await f.store.write(record)
  f.calls.length = 0
  return { ...f, state, report: record.report }
}

for (const disposition of ['false_positive', 'accepted_noncritical'] as const) {
  test(`pending final verification survives ${disposition} and continues with existing repair allowance`, async t => {
    const f = await pendingFinalFixture(t)
    assert.deepEqual(reviewFailures(await f.store.read()).map(f => f.id), ['good'])
    await decideTask(f.state, { kind: 'review_failure', identity: f.report.identity,
      reportId: f.report.id, failureId: 'good', disposition, reason: 'Inspected the application.' }, realClock)
    const before = await f.store.read()
    assert.equal(canRepairReviewedTask(before), false)
    assert.deepEqual(manualReviewSubmission(before), { kind: 'verify', label: 'Continue (+15 minutes)' })
    assert.match(finalVerificationStatus(before) ?? '', /time allowance was exhausted/)
    const dashboard = projectDashboardState({ domain: f.state,
      metadata: { epicId: f.state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
      boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: before,
    }).actionRequired
    assert.match(dashboard?.verificationStatus ?? '', /Final verification pending/)
    assert.equal(dashboard?.failureReviewItems?.length, 1)
    await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
    await decideTask(f.state, { kind: 'verify', identity: f.report.identity,
      reportId: f.report.id, timeMs: 300_000, reason: 'Finish required verification.' }, realClock)
    // Reopen the ledger to exercise continuation after restart.
    const granted = await new VerificationStore(f.store.file, realClock).read()
    assert.equal(granted.repairsPerItemLimit, before.repairsPerItemLimit)
    assert.equal(granted.timeAllowanceMs, before.timeAllowanceMs + 300_000)
    assert.equal(granted.grants.at(-1)?.repairs, 0)
    assert.equal(granted.humanRepairRequests.length, 0)
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const after = await f.store.read()
    assert.deepEqual(f.calls, ['fast', 'full', 'review'])
    assert.equal(after.cycles.at(-1)?.kind, 'final_full')
    assert.deepEqual(after.cycles.at(-1)?.plan?.obligations, [])
    assert.equal(after.report?.criteria[0].status, 'met')
    assert.match(after.report?.criteria[0].evidence[0].actual ?? '', /Human Pass/)
    assert.equal(after.report?.unresolved.includes('good'), false)
    assert.equal(after.schedule.finalRequired, false)
    assert.equal(after.invocations.filter(i => i.kind === 'repair').length, 0)
    assert.equal(finalVerificationStatus(after), undefined)
    assert.ok(after.report)
    await assert.rejects(decideTask(f.state, { kind: 'verify', identity: after.report.identity,
      reportId: after.report.id, timeMs: 300_000, reason: 'No pending final pass.' }, realClock), /No unfinished verification workflow/)
  })
}

for (const phase of ['initial_full', 'targeted', 'dismissed'] as const) {
  test(`additional time resumes ${phase} and repairs newly discovered check failures`, async t => {
    const f = await pendingFinalFixture(t)
    let before = await f.store.read()
    if (phase === 'dismissed') {
      await decideTask(f.state, { kind: 'review_failure', identity: f.report.identity,
        reportId: f.report.id, failureId: 'good', disposition: 'false_positive', reason: 'Inspected behavior.' }, realClock)
      before = await f.store.read()
    }
    if (phase === 'initial_full') {
      before.schedule.phase = 'initial_full'
      before.schedule.queue = []
      before.schedule.finalRequired = false
      await f.store.write(before)
    }
    assert.deepEqual(manualReviewSubmission(before), { kind: 'verify', label: 'Continue (+15 minutes)' })
    await decideTask(f.state, { kind: 'verify', identity: f.report.identity,
      reportId: f.report.id, timeMs: 900_000, reason: 'Continue the workflow.' }, realClock)
    const granted = await new VerificationStore(f.store.file, realClock).read()
    assert.deepEqual(granted.schedule, before.schedule)
    assert.equal(granted.repairsPerItemLimit, before.repairsPerItemLimit)
    assert.equal(granted.timeAllowanceMs, before.timeAllowanceMs + 900_000)
    const checks = f.dependencies.checks
    let buildBroken = true
    f.dependencies.checks = async (...args) => {
      const checked = await checks(...args)
      if (!buildBroken) return checked
      return { ...checked, result: { ...checked.result, passed: false, checks: [{
        name: 'build', command: 'build', required: true, passed: false, skipped: false,
        exitCode: 1, durationMs: 0, outputTruncated: false,
        stdoutPreview: '', stderrPreview: 'Build defect', findings: [],
      }] } }
    }
    const repair = f.dependencies.repair
    f.dependencies.repair = async (state, feedback, operation) => {
      if (feedback.includes('check:build')) buildBroken = false
      return repair(state, feedback, operation)
    }
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const after = await f.store.read()
    assert.equal(after.schedule.finalRequired, false)
    assert.equal(after.schedule.phase, 'done')
    assert.deepEqual(after.invocations.filter(i => i.kind === 'repair').map(i => i.repairItemId),
      phase === 'targeted' ? ['T1:AC1', 'check:build'] : ['check:build'])
    assert.equal(after.cycles.at(-1)?.kind, 'final_full')
    assert.equal(after.report?.readiness, 'needs_manual_confirmation')
  })
}

test('additional time explicitly resumes an interrupted repair within its existing attempt limit', async t => {
  const f = await pendingFinalFixture(t)
  const record = await f.store.read()
  assert.notEqual(record.pausedAt, undefined)
  record.deadline = (record.pausedAt as number) + 30_000
  await f.store.write(record)
  const repair = f.dependencies.repair
  const controller = new AbortController()
  f.dependencies.repair = async () => {
    controller.abort(new Error('Deadline interrupted repair'))
    throw controller.signal.reason
  }
  await runTaskVerification(f.state, controller.signal, f.dependencies)
  const interrupted = await f.store.read()
  assert.equal(interrupted.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(interrupted.invocations.at(-1)?.completed, false)
  assert.ok(interrupted.report)
  await decideTask(f.state, { kind: 'verify', identity: interrupted.report.identity,
    reportId: interrupted.report.id, timeMs: 900_000, reason: 'Continue the interrupted workflow.' }, realClock)
  f.dependencies.repair = repair
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const after = await f.store.read()
  const repairs = after.invocations.filter(i => i.kind === 'repair')
  assert.equal(repairs.length, 2)
  assert.equal(repairs[1].completed, true)
  assert.equal(after.repairsPerItemLimit, interrupted.repairsPerItemLimit)
  assert.equal(after.schedule.phase, 'done')
  assert.equal(after.schedule.finalRequired, false)
})

test('final verification skips only the accepted command under a shared criterion', async t => {
  const f = await fixture(t, 0)
  const original = f.plan.obligations[0]
  f.plan.obligations.push({ ...original, id: 'sibling', execution: shell(assertionCommand('true')) })
  await f.store.write(f.record)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.ok(record.report)
  record.schedule.phase = 'final_full'
  record.schedule.finalRequired = true
  await f.store.write(record)
  await decideTask(state, { kind: 'review_failure', identity: record.report.identity,
    reportId: record.report.id, failureId: 'good', disposition: 'accepted_noncritical',
    reason: 'Confirmed manually.' }, realClock)
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const after = await f.store.read()
  assert.deepEqual(after.report?.cycle?.evidence.map(e => e.obligationId), ['sibling'])
  assert.deepEqual(after.plan?.obligations.map(o => o.id), ['good', 'sibling'])
  assert.equal(after.report?.readiness, 'verified')
  assert.deepEqual(reviewFailures(after), [])
  assert.equal(after.report?.criteria[0].evidence[0].method, 'human_only')
  assert.match(after.report?.criteria[0].evidence[0].actual ?? '', /Confirmed manually/)
})

test('human passes survive interrupted final verification', async t => {
  const f = await pendingFinalFixture(t)
  await decideTask(f.state, { kind: 'review_failure', identity: f.report.identity,
    reportId: f.report.id, failureId: 'good', disposition: 'accepted_noncritical',
    reason: 'Confirmed manually.' }, realClock)
  await decideTask(f.state, { kind: 'verify', identity: f.report.identity,
    reportId: f.report.id, timeMs: 300_000, reason: 'Finish verification.' }, realClock)
  const interrupted = await runTaskVerification(f.state, new AbortController().signal, {
    ...f.dependencies, review: async () => { throw new Error('Review interrupted') },
  })
  const pending = await f.store.read()
  assert.equal(pending.schedule.finalRequired, true)
  assert.equal(pending.report?.criteria[0].status, 'met')
  await runTaskVerification(interrupted, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.deepEqual(resumed.report?.cycle?.plan?.obligations, [])
  assert.equal(resumed.report?.criteria[0].status, 'met')
})

test('ordinary resume runs pending final verification after finding dismissal', async t => {
  const f = await pendingFinalFixture(t)
  await decideTask(f.state, { kind: 'review_failure', identity: f.report.identity,
    reportId: f.report.id, failureId: 'good', disposition: 'false_positive', reason: 'Inspected behavior.' }, realClock)
  const record = await f.store.read()
  assert.notEqual(record.pausedAt, undefined)
  record.deadline = (record.pausedAt as number) + 30_000
  await f.store.write(record)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  assert.deepEqual(f.calls, ['fast', 'full', 'review'])
  const after = await f.store.read()
  assert.equal(after.schedule.finalRequired, false)
  assert.equal(after.cycles.at(-1)?.kind, 'final_full')
  assert.equal(after.invocations.filter(i => i.kind === 'repair').length, 0)
})

test('expired final verification waits for a time grant without becoming a repair item', async t => {
  const f = await pendingFinalFixture(t)
  await decideTask(f.state, { kind: 'review_failure', identity: f.report.identity,
    reportId: f.report.id, failureId: 'good', disposition: 'false_positive', reason: 'Confirmed behavior.' }, realClock)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const after = await f.store.read()
  assert.deepEqual(f.calls, [])
  assert.equal(after.schedule.finalRequired, true)
  assert.equal(after.report?.usage.remainingMs, 0)
  assert.ok(!reviewFailures(after).some(f => f.id.startsWith('problem:')))
  assert.equal(manualReviewSubmission(after).kind, 'verify')
})

test('requesting a real fix still repairs once before required final verification', async t => {
  const f = await pendingFinalFixture(t)
  await decideTask(f.state, { kind: 'review_failure', identity: f.report.identity,
    reportId: f.report.id, failureId: 'good', disposition: 'request_fix', reason: 'Observed application defect.' }, realClock)
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'verify')
  await decideTask(f.state, latestTaskRepairRequest(f.report, { repairs: 1, timeMs: 300_000 }, false), realClock)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const after = await f.store.read()
  assert.deepEqual(f.calls, ['repair', 'fast', 'full', 'review'])
  assert.equal(after.schedule.finalRequired, false)
  assert.equal(after.cycles.at(-1)?.kind, 'final_full')
  assert.equal(after.invocations.filter(i => i.kind === 'repair').length, 1)
})

test('manual checklist persists edits, blocks ordinary approval, and resets only for a new report', async t => {
  const f = await manualFixture(t)
  assert.deepEqual(f.review.items.map(i => i.status), ['not_checked', 'not_checked'])
  assert.ok(f.state.lastVerificationReportPath)
  const immutableReport = await fs.readFile(f.state.lastVerificationReportPath, 'utf8')
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
  await f.update(0, 'passed')
  await f.update(1, 'failed', 'A/D do not move the paddle')
  const reopened = await new VerificationStore(f.store.file, realClock).read()
  assert.deepEqual(reopened.manualReviews[0].items.map(i => i.status), ['passed', 'failed'])
  assert.equal(reopened.manualReviews[0].items[1].observation, 'A/D do not move the paddle')
  assert.equal(await fs.readFile(f.state.lastVerificationReportPath, 'utf8'), immutableReport)
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
  await f.update(1, 'passed')
  const accepted = await decideTask(f.state, { kind: 'approve' }, realClock)
  await assertAcceptedReport(accepted, realClock)
  await f.update(1, 'not_checked')
  await assert.rejects(assertAcceptedReport(accepted, realClock), /review checklist/)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const next = await f.store.read()
  assert.equal(next.manualReviews.length, 2)
  assert.deepEqual(next.manualReviews[1].items.map(i => i.status), ['not_checked', 'not_checked'])
  assert.equal(next.manualReviews[0].items[1].status, 'not_checked')
  await assert.rejects(f.update(0, 'passed'), /current attempt\/report/)
})

test('human failure on a verified report reaches implementation before checks and consumes one explicit repair', async t => {
  const f = await manualFixture(t)
  await f.update(0, 'passed')
  await f.update(1, 'failed', 'A/D do not move the paddle')
  // Plain reverification must not submit this feedback to an implementer.
  const calls: string[] = []
  const dependencies = { ...f.dependencies,
    repair: async (state: EpicDomainState, feedback: string) => {
      assert.match(feedback, /Compare arrow and A\/D paddle movement/)
      assert.match(feedback, /A\/D do not move the paddle/)
      const charged = await f.store.read()
      assert.equal(charged.invocations.filter(i => i.kind === 'repair').length, 1)
      assert.ok(charged.humanRepairRequests[0].invocationId)
      calls.push('human repair')
      return state
    },
    checks: async (...args: Parameters<VerificationDependencies['checks']>) => {
      calls.push(args[1]); return f.dependencies.checks(...args)
    },
  }
  const record = await f.store.read()
  const granted = await decideTask(f.state, latestTaskRepairRequest(record.report, { repairs: 1, timeMs: 300_000 }, true), realClock)
  const nextState = await runTaskVerification(granted, new AbortController().signal, dependencies)
  assert.deepEqual(calls, ['human repair', 'fast', 'full'])
  const after = await f.store.read()
  assert.equal(after.humanRepairRequests[0].completed, true)
  assert.equal(after.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(after.report?.readiness, 'verified')
  assert.deepEqual(after.manualReviews.at(-1)?.items.map(i => i.status), ['not_checked', 'not_checked'])
  assert.equal(after.manualReviews[0].items[1].status, 'failed')
  await assert.rejects(decideTask(nextState, { kind: 'approve' }, realClock), /Ordinary approval/)
})

test('resume never submits ungranted manual failures, and unchecked items alone cannot grant a repair', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  const grant = { kind: 'grant' as const, identity: f.review.identity, reportId: f.review.reportId, repairs: 1, timeMs: 300_000, reason: 'Repair' }
  await assert.rejects(decideTask(f.state, grant, realClock), /already verified/)
  await f.update(1, 'failed', 'A/D do not work')
  let repairs = 0
  await runTaskVerification(f.state, new AbortController().signal, { ...f.dependencies, repair: async state => { repairs++; return state } })
  assert.equal(repairs, 0)
  assert.equal((await f.store.read()).grants.length, record.grants.length)
})

test('evidence gaps offer manual review without repair; a recorded manual defect enables repair', async t => {
  const f = await manualFixture(t)
  for (const gap of ['blocked', 'not_attempted', 'inconclusive'] as const) {
    const record = await f.store.read()
    const cycle = record.cycles.at(-1)
    assert.ok(cycle)
    cycle.evidence = cycle.evidence.map(e => ({ ...e, outcome: 'inconclusive', gap, actual: `Verification ${gap}` }))
    const report = { ...constructReviewReport(record, f.review.identity, f.store.remaining(record)), id: f.review.reportId }
    assert.equal(report.readiness, 'needs_manual_confirmation')
    record.report = report
    await f.store.write(record)
    const state = { ...f.state, verificationReadiness: report.readiness }
    const dashboard = () => projectDashboardState({
      domain: state, metadata: { epicId: state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
      boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: record,
    }).actionRequired
    assert.doesNotMatch(dashboard()?.message ?? '', /\/task-repair/)
    assert.ok(!dashboard()?.actions.some(a => a.command === '/task-repair'))
    assert.ok(!dashboard()?.actions.some(a => a.command === '/epic-resume'))
    assert.doesNotMatch(dashboard()?.message ?? '', /Reverify|task-accept|limitations/)
    assert.equal(dashboard()?.actions[0]?.disabled, true)
    assert.doesNotMatch(reviewReportMarkdown(report, '/run/reviews/acceptance.md'), /\/task-repair/)
    assert.doesNotMatch(reviewReportMarkdown(report, '/run/reviews/acceptance.md'), /Reverify/)
    assert.throws(() => latestTaskRepairRequest(report, { repairs: 1, timeMs: 300_000 }, false), /No actionable failure/)
    await assert.rejects(decideTask(state, {
      kind: 'grant', identity: report.identity, reportId: report.id, repairs: 1, timeMs: 300_000, reason: 'Try again',
    }, realClock), /No actionable failure/)
    assert.deepEqual(await f.store.read(), record)
  }
  await f.update(1, 'failed', 'A/D do not move the paddle')
  const record = await f.store.read()
  const report = record.report
  assert.ok(report)
  const dashboard = projectDashboardState({
    domain: { ...f.state, verificationReadiness: report.readiness },
    metadata: { epicId: f.state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
    boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: record,
  }).actionRequired
  assert.equal(dashboard?.actions[0]?.label, 'Continue (request fixes)')
  assert.match(dashboard?.message ?? '', /recorded observations/)
  await decideTask(f.state, latestTaskRepairRequest(report, { repairs: 1, timeMs: 300_000 }, true), realClock)
  assert.match((await f.store.read()).humanRepairRequests[0].feedback, /A\/D do not move the paddle/)
})

test('historical limitations decisions remain audit data and cannot authorize checkpoints', async t => {
  const f = await manualFixture(t)
  await f.update(1, 'failed', 'A/D do not work')
  const record = await f.store.read()
  const historical = {
    kind: 'accept_unresolved' as const, identity: f.review.identity, reportId: f.review.reportId,
    obligations: f.review.items.map(item => item.id), reason: 'Past acceptance', at: realClock.nowMs(),
  }
  record.decisions.push(historical)
  await f.store.write(record)
  assert.deepEqual((await f.store.read()).decisions.at(-1), historical)
  await assert.rejects(assertAcceptedReport(f.state, realClock), /Checkpoint requires acceptance/)
  await assert.rejects(decideTask(f.state, JSON.parse(JSON.stringify(historical)), realClock), /Unsupported task decision/)
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /resolve actionable failures/)
  await f.update(0, 'passed')
  await f.update(1, 'passed')
  const approved = await decideTask(f.state, { kind: 'approve' }, realClock)
  await assertAcceptedReport(approved, realClock)
  const saved = await f.store.read()
  assert.deepEqual(saved.decisions[0], historical)
  assert.equal(saved.decisions.at(-1)?.kind, 'approve')
})

test('completed manual review approves evidence gaps directly and checkpoints the saved decision', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  const cycle = record.cycles.at(-1)
  assert.ok(cycle)
  cycle.evidence = cycle.evidence.map(e => ({ ...e, outcome: 'inconclusive', gap: 'inconclusive', actual: 'Canvas content could not be inspected.' }))
  cycle.problems = [{ stage: 'obligation', obligationIds: ['good'], message: 'Verifier could not establish the expected outcome.' }]
  record.report = { ...constructReviewReport(record, f.review.identity, f.store.remaining(record)), id: f.review.reportId }
  const report = structuredClone(record.report)
  assert.equal(report.readiness, 'needs_manual_confirmation')
  await f.store.write(record)
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Complete the review checklist/)
  await f.update(0, 'passed')
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'incomplete')
  await f.update(1, 'passed')
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'approve')
  const state = { ...f.state, verificationReadiness: report.readiness }
  const dashboard = projectDashboardState({
    domain: state, metadata: { epicId: state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
    boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: await f.store.read(),
  }).actionRequired
  assert.equal(dashboard?.actions[0]?.label, 'Continue (approve task)')
  assert.equal(dashboard?.actions[0]?.disabled, false)
  assert.match(dashboard?.message ?? '', /All manual review steps passed/)
  assert.doesNotMatch(dashboard?.message ?? '', /limitations|task-accept/)
  const approved = await decideTask(state, { kind: 'approve' }, realClock)
  assert.equal(approved.taskApproved, true)
  assert.deepEqual(await assertAcceptedReport(approved, realClock), report)
  const saved = await f.store.read()
  assert.deepEqual(saved.report, report)
  assert.equal(saved.decisions.at(-1)?.kind, 'approve')
  assert.deepEqual(saved.decisions.at(-1)?.obligations, report.unresolved)
  assert.match(saved.decisions.at(-1)?.reason ?? '', /manual review steps passed/)
  await f.update(0, 'not_checked')
  await assert.rejects(assertAcceptedReport(approved, realClock), /completed review checklist/)
  await f.update(0, 'passed')
  saved.report = { ...structuredClone(report), readiness: 'issues_remaining' }
  saved.report.criteria[0].evidence[0].outcome = 'fail'
  saved.report.criteria[0].evidence[0].actual = 'Observed application defect.'
  saved.manualReviews = (await f.store.read()).manualReviews
  await f.store.write(saved)
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'grant')
  await assert.rejects(decideTask(state, { kind: 'approve' }, realClock), /resolve actionable failures/)
  await assert.rejects(assertAcceptedReport(approved, realClock), /no actionable failures/)
})

test('invalid manual updates and failed writes retain the previous saved status', async t => {
  const f = await manualFixture(t)
  await assert.rejects(f.update(1, 'failed'), /observation/)
  const before = await fs.readFile(f.store.file, 'utf8')
  const original = VerificationStore.prototype.write
  const mock = t.mock.method(VerificationStore.prototype, 'write', async function(this: VerificationStore, ...args: Parameters<VerificationStore['write']>) {
    if (this.file === f.store.file) throw new Error('disk full')
    return original.apply(this, args)
  })
  await assert.rejects(f.update(0, 'passed'), /disk full/)
  mock.mock.restore()
  assert.equal(await fs.readFile(f.store.file, 'utf8'), before)
})

test('interrupted human repair remains charged; plain resume cannot repeat it, and a fresh grant can', async t => {
  const f = await manualFixture(t)
  await f.update(1, 'failed', 'A/D do not work')
  await decideTask(f.state, latestTaskRepairRequest((await f.store.read()).report, { repairs: 1, timeMs: 300_000 }, true), realClock)
  let calls = 0
  const dependencies = { ...f.dependencies, repair: async () => { calls++; throw new Error('Interrupted human repair') } }
  const interrupted = await runTaskVerification(f.state, new AbortController().signal, dependencies)
  let record = await f.store.read()
  assert.equal(calls, 1)
  assert.ok(record.humanRepairRequests[0].invocationId)
  assert.equal(record.humanRepairRequests[0].completed, false)
  await runTaskVerification(interrupted, new AbortController().signal, dependencies)
  assert.equal(calls, 1)
  record = await f.store.read()
  const current = record.manualReviews.at(-1)
  assert.ok(current)
  await decideTask(interrupted, { kind: 'update_manual_review', identity: current.identity, reportId: current.reportId, itemId: current.items[1].id, status: 'failed', observation: 'Still broken', reason: 'Retest' }, realClock)
  await decideTask(interrupted, latestTaskRepairRequest(record.report, { repairs: 1, timeMs: 300_000 }, true), realClock)
  await runTaskVerification(interrupted, new AbortController().signal, { ...dependencies, repair: async state => { calls++; return state } })
  assert.equal(calls, 2)
  record = await f.store.read()
  assert.equal(record.invocations.filter(i => i.kind === 'repair').length, 2)
  assert.equal(record.humanRepairRequests[1].completed, true)
})

test('dashboard continues after manual review without limitation dialogs', async t => {
  const f = await manualFixture(t)
  const actions = async () => {
    const record = await f.store.read()
    return projectDashboardState({ domain: f.state, metadata: { epicId: f.state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() }, boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: record }).actionRequired?.actions
  }
  const unchecked = await actions()
  assert.equal(unchecked?.[0]?.id, 'manual-review-submit')
  assert.equal(unchecked?.[0]?.label, 'Continue (complete manual review)')
  assert.ok(unchecked?.[0]?.manualReview)
  assert.ok(!unchecked?.some(a => ['approve-task-results', 'task-repair', 'task-accept'].includes(a.id)))
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'incomplete')
  await f.update(0, 'passed')
  assert.equal((await actions())?.[0]?.label, 'Continue (complete manual review)')
  await f.update(0, 'not_checked')
  await f.update(1, 'failed', 'A/D do not work')
  assert.equal((await actions())?.[0]?.label, 'Continue (request fixes)')
  assert.ok(!(await actions())?.some(a => a.command === '/task-repair'))
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'grant')
  await f.update(0, 'passed')
  await f.update(1, 'passed')
  const passed = await actions()
  assert.equal(passed?.[0]?.id, 'manual-review-submit')
  assert.equal(passed?.[0]?.label, 'Continue (approve task)')
  assert.ok(!passed?.some(a => a.command === '/task-repair'))
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'approve')
  const automatedFailure = await f.store.read()
  assert.ok(automatedFailure.report)
  automatedFailure.report.readiness = 'issues_remaining'
  automatedFailure.report.unresolved = ['T1:AC1']
  automatedFailure.report.criteria[0].evidence[0].outcome = 'fail'
  await f.store.write(automatedFailure)
  assert.equal((await actions())?.[0]?.label, 'Continue (request fixes)')
  assert.ok(!(await actions())?.some(a => a.command === '/task-repair'))
  assert.match(reviewReportMarkdown(automatedFailure.report, '/run/reviews/acceptance.md'), /Continue \(request fixes\)/)
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'grant')
  await assert.rejects(f.update(0, 'failed', 'Rendering is broken'), /Complete failure review/)
  assert.equal((await actions())?.[0]?.label, 'Continue (request fixes)')
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'grant')
})


test('likely failures block approval and allow repair without human confirmation', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  const cycle = record.cycles.at(-1)
  assert.ok(cycle)
  cycle.evidence = cycle.evidence.map(e => ({
    ...e, outcome: 'likely-fail',
    suspectedFailure: {
      contradiction: 'Paddle remained centered after held inputs.',
      uncertainty: 'Keyboard delivery is uncertain.',
      confirmationCheck: 'Focus the canvas and measure key state and paddle position.',
    },
  }))
  const report = { ...constructReviewReport(record, f.review.identity, f.store.remaining(record)), id: f.review.reportId }
  record.report = report
  assert.equal(report.readiness, 'issues_remaining')
  assert.equal(report.criteria[0].status, 'not_met')
  assert.equal(canRepairReviewedTask(record), true)
  assert.ok(report.unresolved.length)
  assert.match(reviewReportMarkdown(report, '/run/reviews/acceptance.md'), /Confirmation check: Focus the canvas/)
  await f.store.write(record)
  await assert.rejects(f.update(0, 'passed'), /Complete failure review/)
  assert.deepEqual(manualReviewSubmission(await f.store.read()), { kind: 'grant', label: 'Continue (request fixes)' })
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /likely failures/)
  await decideTask(f.state, {
    kind: 'grant', identity: report.identity, reportId: report.id, repairs: 1, timeMs: 300_000, reason: 'Fix observed paddle failure',
  }, realClock)
  assert.match((await f.store.read()).humanRepairRequests[0].feedback, /diagnose and fix/)
})

for (const persistent of [false, true]) {
  test(`observed paddle failure ${persistent ? 'exhausts repair allowance' : 'is repaired and fully verified'} despite a passing static review`, async t => {
    const f = await fixture(t, 1)
    const reproduction = JSON.stringify([{ action: 'hold', keys: ['ArrowLeft'], durationMs: 300 }])
    const artifact = path.join(path.dirname(f.store.file), 'paddle-before-after.png')
    await fs.writeFile(artifact, 'fixture')
    const review = f.dependencies.review
    f.dependencies.review = async (state, cycle, operation, context) => {
      const result = await review(state, cycle, operation, context)
      if (persistent || cycle.kind === 'initial_full') {
        const evidence = cycle.evidence[0]
        evidence.outcome = 'likely-fail'
        evidence.actual = 'Paddle remained centered after held ArrowLeft input.'
        evidence.reproduction = reproduction
        evidence.attachments = [artifact]
        evidence.suspectedFailure = {
          contradiction: evidence.actual,
          uncertainty: 'Input delivery is uncertain.',
          confirmationCheck: 'Measure received input and resulting state together.',
        }
      }
      return result
    }
    if (persistent) await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
    const repair = f.dependencies.repair
    f.dependencies.repair = async (state, feedback, operation) => {
      assert.match(feedback, /Paddle remained centered/)
      assert.ok(feedback.includes(artifact))
      assert.ok(feedback.includes('ArrowLeft'))
      assert.match(feedback, /Before changing application code, identify a concrete defect/)
      assert.match(feedback, /If no defect is established, report what you checked/)
      assert.match(feedback, /demonstrate the expected behavior/)
      return persistent ? state : repair(state, feedback, operation)
    }
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const saved = await f.store.read()
    assert.equal(saved.invocations.filter(i => i.kind === 'repair').length, 1)
    assert.equal(saved.cycles[1].target?.action, 'repair')
    assert.equal(saved.cycles[1].target?.criterionId, 'T1:AC1')
    assert.ok(saved.cycles[0].review?.passed)
    if (persistent) {
      assert.equal(saved.report?.readiness, 'issues_remaining')
      assert.equal(saved.report?.criteria[0].status, 'not_met')
    } else {
      assert.equal(saved.report?.readiness, 'verified')
      assert.deepEqual(saved.cycles.map(c => c.kind), ['initial_full', 'targeted', 'final_full'])
    }
  })
}


test('legacy unverified ledger evidence is rejected without conversion', async t => {
  const f = await fixture(t)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const saved = JSON.parse(await fs.readFile(f.store.file, 'utf8'))
  saved.cycles[0].evidence[0].outcome = 'unverified'
  const legacy = JSON.stringify(saved)
  await fs.writeFile(f.store.file, legacy)
  await assert.rejects(f.store.read(), /Incompatible task verification evidence outcome: unverified.*no migration/)
  assert.equal(await fs.readFile(f.store.file, 'utf8'), legacy)
})


for (const disposition of ['false_positive', 'accepted_noncritical'] as const) {
  test(`${disposition} permits approval after manual review, preserves evidence, and expires with the report`, async t => {
    const f = await manualFixture(t)
    const record = await f.store.read()
    assert.ok(record.report)
    record.report.readiness = 'issues_remaining'
    record.report.criteria[0].evidence[0].outcome = 'fail'
    record.report.criteria[0].evidence[0].actual = 'SVG namespace matched HTTP URL regex'
    record.report.unresolved = ['good']
    await f.store.write(record)
    const originalReport = structuredClone(record.report)
    const request = { kind: 'review_failure' as const, identity: record.report.identity,
      reportId: record.report.id, failureId: 'good', disposition,
      reason: 'Embedded SVG needs no external resource.' }
    await assert.rejects(decideTask(f.state, { ...request, reason: ' ' }, realClock), /explicit reason/)
    await assert.rejects(decideTask(f.state, { ...request, failureId: 'unknown' }, realClock), /current report/)
    await assert.rejects(decideTask(f.state, { ...request, reportId: 'stale' }, realClock), /current attempt/)
    const proceed = { kind: 'complete_failure_review' as const, identity: request.identity,
      reportId: request.reportId, reason: 'Start manual checks.' }
    await assert.rejects(decideTask(f.state, proceed, realClock), /Resolve all findings/)
    await decideTask(f.state, request, realClock)
    const resolved = await f.store.read()
    assert.deepEqual(manualReviewSubmission(resolved), {
      kind: 'manual', label: 'Continue to manual review',
    })
    assert.equal(failureReviewItems(resolved)[0].status, 'passed')
    await assert.rejects(f.update(0, 'passed'), /Complete failure review/)
    await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
    await decideTask(f.state, proceed, realClock)
    const manual = await new VerificationStore(f.store.file, realClock).read()
    assert.equal(manualReviewSubmission(manual).kind, 'incomplete')
    assert.deepEqual(manual.decisions, resolved.decisions)
    await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
    await f.update(0, 'passed')
    await f.update(1, 'passed')
    const reviewed = await f.store.read()
    assert.deepEqual(manualReviewSubmission(reviewed), {
      kind: 'approve', label: 'Continue (approve task)',
    })
    assert.equal(canRepairReviewedTask(reviewed), false)
    assert.deepEqual(reviewed.report, originalReport)
    const dashboard = projectDashboardState({
      domain: f.state, metadata: { epicId: f.state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
      boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: reviewed,
    }).actionRequired
    assert.ok(!dashboard?.actions.some(a => a.id === 'manual-review-failures'))
    assert.equal(dashboard?.failureReviewItems, undefined)
    assert.equal(dashboard?.actions[0].label, 'Continue (approve task)')
    assert.equal(dashboard?.actions[0].disabled, false)
    assert.ok(!dashboard?.actions.some(a => a.command === '/task-repair'))
    assert.match(failureReviewItems(reviewed)[0].observation, /Embedded SVG needs no external resource/)
    const approved = await decideTask(f.state, { kind: 'approve' }, realClock)
    await assertAcceptedReport(approved, realClock)
    await assert.rejects(decideTask(f.state, { kind: 'grant', identity: request.identity,
      reportId: request.reportId, repairs: 1, timeMs: 300_000, reason: 'Repair' }, realClock), /No actionable failure/)
    await assert.rejects(decideTask(f.state, { ...request, disposition: 'request_fix' }, realClock), /already complete/)
    const next = await f.store.read()
    assert.ok(next.report)
    next.report.id = 'new-report'
    next.manualReviews.push({ ...structuredClone(f.review), reportId: 'new-report' })
    await f.store.write(next)
    assert.equal(reviewFailures(await f.store.read())[0].decision, undefined)
    assert.equal(manualReviewSubmission(await f.store.read()).kind, 'grant')
  })
}

test('manual repair preserves accepted findings and starts a fresh checklist after verification', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  const report = record.report
  assert.ok(report)
  report.readiness = 'issues_remaining'
  report.criteria[0].evidence[0].outcome = 'fail'
  report.unresolved = ['good']
  await f.store.write(record)
  const current = { identity: report.identity, reportId: report.id }
  await decideTask(f.state, { ...current, kind: 'review_failure', failureId: 'good',
    disposition: 'accepted_noncritical', reason: 'Accept this finding.' }, realClock)
  await decideTask(f.state, { ...current, kind: 'complete_failure_review', reason: 'Start manual checks.' }, realClock)
  await f.update(0, 'failed', 'Paddle leaves the board.')
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'grant')
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
  const granted = await decideTask(f.state, latestTaskRepairRequest(report, { repairs: 1, timeMs: 300_000 }, true), realClock)
  const pending = await f.store.read()
  assert.ok(dismissedRepairItemIds(pending).has('good'))
  assert.match(pending.humanRepairRequests[0].feedback, /Paddle leaves the board/)
  assert.match(pending.humanRepairRequests[0].feedback, /Accept this finding/)
  await runTaskVerification(granted, new AbortController().signal, f.dependencies)
  const next = await f.store.read()
  assert.notEqual(next.report?.id, report.id)
  assert.equal(next.manualReviews.at(-1)?.failureReviewCompletedAt, undefined)
  assert.deepEqual(next.manualReviews.at(-1)?.items.map(i => i.status), ['not_checked', 'not_checked'])
})

test('mixed finding decisions keep real issues blocking and include all human instructions in repair', async t => {
  const f = await manualFixture(t)
  await f.update(0, 'passed')
  await f.update(1, 'passed')
  const record = await f.store.read()
  assert.ok(record.report)
  record.report.readiness = 'issues_remaining'
  const evidence = record.report.criteria[0].evidence[0]
  evidence.outcome = 'fail'
  record.report.criteria[0].evidence.push({ ...evidence, obligationId: 'real-defect', actual: 'Paddle leaves board' })
  record.report.unresolved = ['good', 'real-defect']
  await f.store.write(record)
  const base = { kind: 'review_failure' as const, identity: record.report.identity, reportId: record.report.id }
  await decideTask(f.state, { ...base, failureId: 'good', disposition: 'false_positive', reason: 'Namespace only.' }, realClock)
  await decideTask(f.state, { ...base, failureId: 'real-defect', disposition: 'request_fix', reason: 'Paddle must stay inside board.' }, realClock)
  await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
  await decideTask(f.state, { kind: 'grant', identity: base.identity, reportId: base.reportId,
    repairs: 1, timeMs: 300_000, reason: 'Fix real issues.' }, realClock)
  const feedback = (await f.store.read()).humanRepairRequests[0].feedback
  assert.match(feedback, /False positive — skip fix/)
  assert.match(feedback, /Paddle must stay inside board/)
})

test('failure checklist editor marks statuses directly and supports observation cancellation', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  assert.ok(record.report)
  record.report.criteria[0].evidence[0].outcome = 'fail'
  const failure = reviewFailures(record)[0]
  await assert.rejects(editFailureReview(record, failure.id, undefined, async () => ''), /Mark the step Pass or Fail/)
  for (const [status, disposition] of [['passed', 'accepted_noncritical'], ['failed', 'request_fix'], ['not_checked', 'not_checked']] as const) {
    const request = await editFailureReview(record, failure.id, status, async () => { throw Error('Must not open') })
    assert.equal(request?.disposition, disposition)
    assert.ok(request?.reason.trim())
  }
  record.decisions.push({ kind: 'false_positive', identity: record.report.identity, reportId: record.report.id,
    obligations: [failure.id], reason: 'Works correctly.', at: 1 })
  assert.equal(await editFailureReview(record, failure.id, undefined, async () => undefined), undefined)
  await assert.rejects(editFailureReview(record, failure.id, undefined, async () => ' '), /explicit reason/)
  await assert.rejects(editFailureReview(record, 'unknown', 'passed', async () => ''), /Unknown failure review step/)
})

test('resetting a failure to Unchecked clears its current decisions and restores repair eligibility', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  assert.ok(record.report)
  record.report.readiness = 'issues_remaining'
  const evidence = record.report.criteria[0].evidence[0]
  evidence.outcome = 'fail'
  record.report.criteria[0].evidence.push({ ...evidence, obligationId: 'other-failure' })
  record.decisions.push({ kind: 'accepted_noncritical', identity: record.report.identity,
    reportId: 'previous-report', obligations: ['good'], reason: 'Previous report decision.', at: 1 })
  await f.store.write(record)
  const originalReport = structuredClone(record.report)
  const base = { kind: 'review_failure' as const, identity: record.report.identity, reportId: record.report.id }
  await decideTask(f.state, { ...base, failureId: 'other-failure', disposition: 'accepted_noncritical',
    reason: 'Accept the other issue.' }, realClock)

  for (const disposition of ['accepted_noncritical', 'false_positive', 'request_fix'] as const) {
    // Multiple decisions for this finding must not reappear after resetting it.
    for (const choice of ['accepted_noncritical', disposition] as const)
      await decideTask(f.state, { ...base, failureId: 'good', disposition: choice,
        reason: 'Current finding decision.' }, realClock)
    const before = await f.store.read()
    assert.equal(failureReviewItems(before)[0].status, disposition === 'request_fix' ? 'failed' : 'passed')
    const preserved = before.decisions.filter(d => d.reportId !== base.reportId || !d.obligations.includes('good'))
    const request = await editFailureReview(before, 'good', 'not_checked', async () => { throw Error('Must not open') })
    assert.ok(request)
    await assert.rejects(decideTask(f.state, { ...request, reportId: 'stale' }, realClock), /current attempt/)
    await assert.rejects(decideTask(f.state, { ...request, failureId: 'unknown' }, realClock), /current report/)
    await decideTask(f.state, request, realClock)

    const reset = await f.store.read()
    assert.deepEqual(reset.decisions, preserved)
    assert.deepEqual(reset.report, originalReport)
    assert.equal(failureReviewItems(reset)[0].status, 'not_checked')
    assert.equal(failureReviewItems(reset)[0].observation, '')
    assert.equal(failureReviewItems(reset)[1].status, 'passed')
    assert.equal(reviewFailures(reset)[0].decision, undefined)
    assert.equal(dismissedRepairItemIds(reset).has('good'), false)
    assert.equal(canRepairReviewedTask(reset), true)
    assert.equal(manualReviewSubmission(reset).kind, 'grant')
    await assert.rejects(decideTask(f.state, { kind: 'approve' }, realClock), /Ordinary approval/)
  }
})


for (const unresolved of [
  ['check:install', 'check:full'],
  ['check:full', 'check:install'],
  ['check:full'],
]) {
  test(`a failed full check survives a passing fast check with the same name (${unresolved.join(', ')})`, async t => {
    const f = await manualFixture(t)
    const record = await f.store.read()
    assert.ok(record.report?.cycle?.fast)
    assert.ok(record.report.cycle.full)
    record.report.readiness = 'issues_remaining'
    record.report.unresolved = unresolved
    const failedCheck = {
      name: 'install', command: 'npm ls --all --json', required: true, passed: false,
      exitCode: 1, durationMs: 0, outputTruncated: false,
      stdoutPreview: '', stderrPreview: 'Invalid dependency', findings: [],
    }
    record.report.cycle.fast.checks = [{ ...failedCheck, passed: true, exitCode: 0, stderrPreview: '' }]
    record.report.cycle.full.passed = false
    record.report.cycle.full.checks = [failedCheck]
    const failures = reviewFailures(record)
    assert.deepEqual(failures.map(failure => failure.id),
      unresolved.includes('check:install') ? ['check:install'] : ['check:full'])
    if (unresolved.includes('check:install')) assert.equal(failures[0].actual, 'Invalid dependency')
    assert.equal(canRepairReviewedTask(record), true)
    assert.equal(manualReviewSubmission(record).kind, 'grant')
  })
}

test('likely findings and check failures can be individually dismissed without hiding raw evidence', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  assert.ok(record.report)
  record.report.readiness = 'issues_remaining'
  const evidence = record.report.criteria[0].evidence[0]
  evidence.outcome = 'likely-fail'
  evidence.suspectedFailure = { contradiction: 'Image URL detected', uncertainty: 'May be inline', confirmationCheck: 'Inspect URL' }
  record.report.unresolved = ['good', 'check:build', 'problem:1']
  record.report.problems = ['Validator rejected namespace URL']
  assert.ok(record.report.cycle?.fast)
  record.report.cycle.fast.checks.push({
    name: 'build', command: 'build', required: true, passed: false, exitCode: 1,
    durationMs: 0, outputTruncated: false, stdoutPreview: '', stderrPreview: 'Validator rejected namespace URL', findings: [],
  })
  await f.store.write(record)
  assert.deepEqual(reviewFailures(record).map(f => f.id), ['good', 'check:build'])
  for (const failureId of ['good', 'check:build']) {
    await decideTask(f.state, { kind: 'review_failure', identity: record.report.identity,
      reportId: record.report.id, failureId, disposition: 'false_positive', reason: 'Confirmed validator error.' }, realClock)
  }
  await decideTask(f.state, { kind: 'complete_failure_review', identity: record.report.identity,
    reportId: record.report.id, reason: 'Reviewed both findings.' }, realClock)
  await f.update(0, 'passed')
  await f.update(1, 'passed')
  assert.equal(manualReviewSubmission(await f.store.read()).kind, 'approve')
  const approved = await decideTask(f.state, { kind: 'approve' }, realClock)
  assert.deepEqual(await assertAcceptedReport(approved, realClock), record.report)
  const saved = await f.store.read()
  const decision = saved.decisions.find(d => d.kind === 'false_positive')
  assert.ok(decision)
  decision.reason = ' '
  await f.store.write(saved)
  await assert.rejects(f.store.read(), /Invalid persisted failure review/)
})


test('mixed review runs the requested repair once and does not automatically repair dismissed findings', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  assert.ok(record.report)
  record.report.readiness = 'issues_remaining'
  const evidence = record.report.criteria[0].evidence[0]
  evidence.outcome = 'fail'
  record.report.criteria[0].evidence.push({ ...evidence, obligationId: 'real-defect', actual: 'Real defect' })
  record.report.unresolved = ['good', 'real-defect']
  await f.store.write(record)
  for (const [failureId, disposition] of [['good', 'false_positive'], ['real-defect', 'request_fix']] as const)
    await decideTask(f.state, { kind: 'review_failure', identity: record.report.identity,
      reportId: record.report.id, failureId, disposition, reason: 'Human inspection.' }, realClock)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  let repairs = 0
  f.dependencies.repair = async state => { repairs++; return state }
  await decideTask(f.state, { kind: 'grant', identity: record.report.identity,
    reportId: record.report.id, repairs: 3, timeMs: 300_000, reason: 'Fix real issue only.' }, realClock)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  assert.equal(repairs, 1)
  const next = await f.store.read()
  assert.equal(next.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.ok(next.report?.cycle?.plan?.obligations.some(o => o.id === 'good'))
  assert.equal(reviewFailures(next).find(f => f.id === 'good')?.decision, undefined)
})


for (const regression of [false, true]) {
  test(`repairs target separate criteria before full regression verification (${regression})`, async t => {
    const f = await fixture(t, 3)
    const names = ['candidate.txt', 'second.txt', 'third.txt']
    await Promise.all(names.map((name, i) => fs.writeFile(path.join(f.root, name), i < 2 ? 'bad' : 'good')))
    f.record.criteria = names.map((name, i) => ({ id: `T1:AC${i + 1}`, text: `${name} is good` }))
    f.record.plan = { ...f.plan, criteria: f.record.criteria, obligations: names.map((name, i) => ({
      id: `file-${i}`, criterionId: `T1:AC${i + 1}`, expected: `${name} is good`, method: 'automated',
      execution: shell(assertionCommand(`require('fs').readFileSync('${name}','utf8') === 'good'`)),
    })) }
    await f.store.write(f.record)
    f.dependencies.repair = async (state, feedback) => {
      const record = await f.store.read()
      const target = record.schedule.queue[0]
      assert.ok(target?.criterionId)
      assert.match(feedback, new RegExp(target.id))
      const i = Number(target.criterionId.slice(-1)) - 1
      await fs.writeFile(path.join(f.root, names[i]), 'good')
      if (regression && i === 1) await fs.writeFile(path.join(f.root, names[2]), 'regression')
      return state
    }
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    assert.deepEqual(record.cycles.map(c => [c.kind, c.evidence.map(e => e.obligationId)]), [
      ['initial_full', ['file-0', 'file-1', 'file-2']],
      ['targeted', ['file-0']], ['targeted', ['file-1']], ['targeted', ['file-1']],
      ['final_full', ['file-0', 'file-1', 'file-2']],
      ...(regression ? [['targeted', ['file-2']], ['final_full', ['file-0', 'file-1', 'file-2']]] : []),
    ])
    assert.equal(record.report?.readiness, 'verified')
    assert.equal(record.invocations.filter(i => i.kind === 'repair').length, regression ? 3 : 2)
    assert.equal(record.schedule.finalRequired, false)
    assert.equal(record.report?.cycle?.kind, 'final_full')
  })
}

test('persistent evidence gaps defer human review until other repairs and the final full pass finish', async t => {
  const f = await fixture(t, 1)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  f.dependencies.reviewSource = async () => ({
    results: [
      {
        obligationId: 'gap',
        outcome: 'inconclusive',
        explanation: 'The input is supplied by an unavailable external module.',
      },
    ],
  })
  f.record.criteria.unshift({ id: 'T1:AC0', text: 'Unmeasurable behavior' })
  f.record.plan = {
    ...f.plan,
    criteria: f.record.criteria,
    obligations: [
      {
        id: 'gap',
        criterionId: 'T1:AC0',
        expected: 'Unmeasurable behavior',
        method: 'source_review',
        question: 'Trace the missing input to its consumer.',
      },
      ...f.plan.obligations,
    ],
  }
  await f.store.write(f.record)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.deepEqual(record.cycles.map(c => [c.kind, c.target?.id]), [
    ['initial_full', undefined], ['targeted', 'T1:AC0'], ['targeted', 'T1:AC1'], ['final_full', undefined],
  ])
  assert.equal(record.report?.readiness, 'needs_manual_confirmation')
  assert.deepEqual(record.report?.unresolved, ['gap'])
  assert.equal(record.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(record.manualReviews.length, 1)
})

for (const gap of ['missing', 'inconclusive'] as const) {
  test(`${gap} evidence is rechecked without a repair or redundant full pass`, async t => {
    const f = await fixture(t)
    const fixtureReview = f.dependencies.review
    f.dependencies.review = async (state, cycle, operation, context) => {
      if (gap === 'missing') cycle.evidence = []
      else {
        cycle.evidence[0].outcome = 'inconclusive'
        cycle.evidence[0].gap = 'inconclusive'
      }
      return fixtureReview(state, cycle, operation, context)
    }
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    assert.deepEqual(record.cycles.map(c => c.kind), ['initial_full', 'targeted'])
    assert.equal(record.invocations.length, 0)
    assert.equal(record.report?.readiness, 'verified')
    assert.equal(record.report?.criteria[0].evidence[0].identity, record.cycles[1].identity)
  })
}

test('old verification ledgers fail explicitly without being rewritten', async t => {
  const f = await fixture(t)
  const legacy = { ...f.record, formatVersion: 1 }
  const serialized = JSON.stringify(legacy)
  await fs.writeFile(f.store.file, serialized)
  await assert.rejects(f.store.read(), /Incompatible task verification ledger format.*No migration/)
  assert.equal(await fs.readFile(f.store.file, 'utf8'), serialized)
})


test('resume verifies a completed repair without invoking the implementer again', async t => {
  const f = await fixture(t, 1)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const controller = new AbortController()
  const checks = f.dependencies.checks
  f.dependencies.checks = async (...args) => {
    const record = await f.store.read()
    if (record.cycles.at(-1)?.kind === 'targeted') {
      controller.abort(new Error('Interrupted after repair'))
      throw controller.signal.reason
    }
    return checks(...args)
  }
  await runTaskVerification(f.state, controller.signal, f.dependencies)
  const interrupted = await f.store.read()
  assert.equal(interrupted.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(interrupted.invocations.find(i => i.kind === 'repair')?.completed, true)
  assert.equal(interrupted.schedule.finalRequired, true)
  assert.notEqual(interrupted.report?.readiness, 'verified')
  f.dependencies.checks = checks
  f.calls.length = 0
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.equal(resumed.report?.readiness, 'verified')
  assert.equal(resumed.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.ok(!f.calls.includes('repair'))
  assert.equal(resumed.cycles.at(-1)?.kind, 'final_full')
})

test('resume processes a completed final cycle without repeating verification after a persistence interruption', async t => {
  const f = await fixture(t, 1)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  record.schedule.phase = 'final_full'
  record.schedule.processedCycleId = record.cycles.at(-2)?.id
  await f.store.write(record)
  f.calls.length = 0
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.deepEqual(f.calls, [])
  assert.equal(resumed.cycles.length, record.cycles.length)
  assert.equal(resumed.report?.readiness, 'verified')
  assert.equal(resumed.schedule.phase, 'done')
})

for (const blockage of ['exception', 'exit127'] as const) {
  test(`blocked prerequisites (${blockage}) stop with the completed repair preserved for resume`, async t => {
    const f = await fixture(t, 1)
    await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
    const checks = f.dependencies.checks
    let blockedCalls = 0
    f.dependencies.checks = async (...args) => {
      const saved = await f.store.read()
      if (saved.schedule.repairInvocationId) {
        blockedCalls++
        if (blockage === 'exception') throw new Error('Prerequisite infrastructure unavailable')
        return { state: args[0], result: {
          suite: args[1], passed: false, introducedFindings: [], preExistingFindings: [], deferredChecks: [],
          checks: [{ name: 'typecheck', command: 'tsc', required: true, passed: false, exitCode: 127,
            durationMs: 0, outputTruncated: false, stdoutPreview: '', stderrPreview: 'Missing executable', findings: [] }],
        } }
      }
      return checks(...args)
    }
    const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const blocked = await f.store.read()
    assert.equal(blockedCalls, blockage === 'exception' ? 3 : 2)
    assert.equal(blocked.schedule.phase, 'targeted')
    assert.equal(blocked.schedule.queue[0]?.id, 'T1:AC1')
    assert.equal(blocked.schedule.finalRequired, true)
    assert.equal(blocked.cycles.at(-1)?.completed, false)
    assert.equal(blocked.invocations.find(i => i.id === blocked.schedule.repairInvocationId)?.completed, true)
    assert.notEqual(blocked.report?.readiness, 'verified')
    f.dependencies.checks = checks
    f.calls.length = 0
    await runTaskVerification(state, new AbortController().signal, f.dependencies)
    const resumed = await f.store.read()
    assert.equal(resumed.report?.readiness, 'verified')
    assert.equal(resumed.invocations.filter(i => i.kind === 'repair').length, 1)
    assert.ok(!f.calls.includes('repair'))
  })
}

test('scoped retry problems resolve chronologically without clearing unrelated or unverified obligations', async t => {
  const f = await fixture(t)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const full = (await f.store.read()).cycles[0]
  const baseline = { ...full, problems: [
    { stage: 'browser_setup' as const, obligationIds: [], message: 'Browser unavailable' },
    { stage: 'browser_exploration' as const, obligationIds: ['good', 'other'], message: 'Exploration blocked' },
    { stage: 'semantic_review' as const, obligationIds: [], message: 'Reviewer unavailable' },
  ] }
  const retry = { ...full, id: 'retry', identity: 'retry', kind: 'targeted' as const,
    review: undefined, browserOpened: true as const, problems: [], evidence: [{ ...full.evidence[0], method: 'agent_browser' as const }] }
  const before = JSON.stringify(baseline)
  const problems = currentVerificationProblems([baseline, retry])
  assert.deepEqual(problems, [
    { stage: 'browser_exploration', obligationIds: ['other'], message: 'Exploration blocked' },
    { stage: 'semantic_review', obligationIds: [], message: 'Reviewer unavailable' },
  ])
  assert.equal(JSON.stringify(baseline), before)
})

test('composed retries retain full review, earlier probes, and evidence review provenance', async t => {
  const f = await fixture(t)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  const full = record.cycles[0]
  assert.ok(full.review)
  // Probe payloads are irrelevant to composition; distinct IDs prove neither set is dropped.
  const firstProbes = [{ id: 'baseline-probe' }] as BrowserProbe[]
  const nextProbes = [{ id: 'retry-probe' }] as BrowserProbe[]
  full.probes = firstProbes
  const evidenceReview = { identity: 'retry', obligationIds: ['good'], result: full.review, limitations: [] }
  const retry = { ...full, id: 'retry', identity: 'retry', kind: 'targeted' as const,
    review: undefined, probes: nextProbes, evidenceReviews: [evidenceReview], problems: [] }
  record.cycles.push(retry)
  const merged = reportVerificationCycle(record, retry.identity)
  assert.equal(merged?.review, full.review)
  assert.deepEqual(merged?.probes, [...firstProbes, ...nextProbes])
  assert.deepEqual(merged?.evidenceReviews, [evidenceReview])
})

for (const outcome of ['pass', 'unavailable', 'uninspected', 'unsupported', 'defect', 'combined', 'combined-limited'] as const) {
  test(`real browser: recovered evidence receives independent review (${outcome})`, async t => {
    const combined = outcome === 'combined' || outcome === 'combined-limited'
    const f = combined ? await projectChangeFixture(t) : await fixture(t, outcome === 'defect' ? 1 : 0)
    const port = await availablePort()
    await fs.writeFile(path.join(f.root, 'counter.html'), '<main>Expected content</main>')
    const state = { ...f.state, devServer: {
      command: process.execPath,
      args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
      url: `http://127.0.0.1:${port}/`, readySelector: 'main',
    } }
    const obligation = { id: 'layout', criterionId: 'T1:AC1', expected: 'Main has expected content', method: 'agent_browser' as const }
    const scope = f.plan.obligations.filter(o => o.changeCheck === 'scope')
    f.record.plan = { ...f.plan, obligations: [obligation, ...scope] }
    if (combined) {
      const review = f.dependencies.review
      f.dependencies.review = async (...args) => {
        const response = await review(...args)
        response.result.acceptanceCriteria.push({ criterion: 'T1:AC1', status: 'met', evidence: 'Changes are in scope.' })
        if (args[1].kind !== 'targeted') return response
        return outcome === 'combined'
          ? { ...response, caseInspections: [], inspectedObligationIds: ['layout'], limitations: [] }
          : { ...response, caseInspections: [], inspectedObligationIds: [], limitations: ['Cannot inspect layout'] }
      }
    }
    f.record.infrastructureLimit = 0
    await f.store.write(f.record)
    const originalOpen = BrowserExecution.open
    let opens = 0
    t.mock.method(BrowserExecution, 'open', async (input: Parameters<typeof BrowserExecution.open>[0]) => {
      if (++opens === 1) throw new Error('Temporary browser setup outage')
      return originalOpen.call(BrowserExecution, input)
    })
    f.dependencies.explore = async (_state, _plan, operation) => {
      assert.match(operation.taskHistory ?? '', /browser_setup/)
      assert.doesNotMatch(operation.taskHistory ?? '', /No defects/)
      assert.ok(operation.bridge)
      const headers = { authorization: `Bearer ${operation.bridge.token}` }
      const response = await fetch(operation.bridge.url, { method: 'POST', headers,
        body: JSON.stringify({ obligationId: obligation.id, steps: [{ action: 'inspect', expression: "document.querySelector('main').textContent === 'Expected content'" }] }),
      })
      assert.equal(response.status, 200)
      const { probe } = await response.json() as BrowserProbeResponse
      const evidenceId = probe.observations[0].id
      const concluded = await fetch(new URL('/conclude', operation.bridge.url), { method: 'POST', headers,
        body: JSON.stringify({ obligationId: obligation.id, conclusion: {
          obligationId: obligation.id, outcome: 'pass', basis: 'observations', evidenceIds: [evidenceId],
          explanation: 'Main has expected text', limitations: [],
          observations: [{ target: 'main', targetIdentity: 'main element', evidenceId, property: 'text matches', value: 'true' }],
          selfCheck: { alternativeExplanation: 'Another element might match', counterEvidence: 'The main element was selected explicitly', wouldPassIfBroken: false, reasoning: 'Different main text fails the check' },
        } }),
      })
      assert.equal(concluded.status, 200, await concluded.text())
    }
    const review = f.dependencies.reviewEvidence
    let reviews = 0
    f.dependencies.reviewEvidence = async (...args) => {
      reviews++
      assert.match(args[2].taskHistory ?? '', /No defects/)
      assert.equal(args[1].probes?.length, 1)
      assert.equal(args[1].evidence[0].obligationId, 'layout')
      assert.equal((await f.store.read()).cycles.at(-1)?.review, undefined)
      if (outcome === 'unavailable') throw new Error('Reviewer unavailable')
      const assessed = await review(...args)
      assert.doesNotThrow(() => validateBrowserEvidenceAssessment(assessed, args[1]))
      assert.throws(() => validateBrowserEvidenceAssessment({ ...assessed, inspectedObligationIds: ['unknown'] }, args[1]), /Unknown inspected obligation ID.*layout/)
      assert.throws(() => validateBrowserEvidenceAssessment({ ...assessed, inspectedObligationIds: ['layout', 'layout'] }, args[1]), /Duplicate inspected obligation ID.*layout/)
      if (outcome === 'uninspected') return { ...assessed, inspectedObligationIds: [], limitations: ['Cannot open cited image'] }
      if (outcome === 'unsupported') return { ...assessed, limitations: ['The cited observation does not establish the claim'] }
      if (outcome === 'defect') return { ...assessed, result: { ...assessed.result, passed: false, findings: [{
        id: 'new:1', severity: 'major', category: 'correctness', file: 'counter.html', affectedPaths: ['counter.html'], repairPaths: ['counter.html'],
        message: 'Related code defect', failureScenario: 'Independent inspection found a defect', requiredFix: 'Fix related markup',
      }] } }
      return assessed
    }
    await runTaskVerification(state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    if (combined) {
      assert.equal(reviews, 0)
      assert.equal(record.cycles[1].evidenceReviews.length, 1)
      assert.ok(record.cycles[1].checkpoint?.stages.includes('evidence_review'))
      assert.ok(record.cycles[1].checkpoint?.stages.includes('semantic_review'))
      assert.equal(record.report?.readiness, outcome === 'combined' ? 'verified' : 'needs_manual_confirmation')
      assert.equal(record.report?.unresolved.includes('review:evidence:layout'), outcome === 'combined-limited')
      return
    }
    assert.equal(reviews, 1)
    assert.equal(record.cycles[0].problems.some(p => p.stage === 'browser_setup'), true)
    assert.equal(record.report?.readiness, outcome === 'unavailable' || outcome === 'uninspected' || outcome === 'unsupported' ? 'needs_manual_confirmation' : 'verified')
    if (outcome === 'pass') {
      assert.deepEqual(record.cycles.map(c => c.kind), ['initial_full', 'targeted'])
      assert.deepEqual(record.report?.problems, [])
      assert.equal(record.report?.cycle?.review?.summary, 'No defects')
      assert.equal(record.report?.cycle?.evidenceReviews.length, 1)
    }
    if (outcome === 'defect') {
      const evidenceReview = record.findingReviews.find(r => r.kind === 'evidence')
      const focusedReview = record.findingReviews.find(r => r.context.targetId)
      assert.ok(evidenceReview)
      assert.ok(focusedReview)
      assert.equal(evidenceReview.context.findings.length, 0)
      assert.equal(focusedReview.context.findings[0].id, evidenceReview.result.findings[0].id)
      assert.equal(focusedReview.result.reconciliation[0].disposition, 'resolved')
      assert.equal(record.findings[0].status, 'resolved')
      assert.equal(record.invocations.filter(i => i.kind === 'repair').length, 1)
      assert.equal(record.cycles[2].target?.kind, 'semantic')
      assert.equal(record.cycles.at(-1)?.kind, 'final_full')
    } else assert.equal(record.invocations.filter(i => i.kind === 'repair').length, 0)
  })
}

test('format 5 scoped ledger rejects malformed diagnostics and inspection coverage', async t => {
  const f = await fixture(t)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.formatVersion, 5)
  assert.ok(record.cycles[0].review)
  record.cycles[0].problems = [{ stage: 'obligation', obligationIds: ['unknown'], message: 'Invalid scope' }]
  await f.store.write(record)
  await assert.rejects(f.store.read(), /problem scope/)
  record.cycles[0].problems = []
  record.cycles[0].evidenceReviews = [{ identity: record.cycles[0].identity, obligationIds: ['good'], result: record.cycles[0].review, limitations: [] }]
  await f.store.write(record)
  await assert.rejects(f.store.read(), /evidence review scope/)
})

test('resuming a blocked evidence-only retry still composes the unchanged full baseline', async t => {
  const f = await fixture(t, 0)
  const review = f.dependencies.review
  f.dependencies.review = async (state, cycle, operation, context) => {
    cycle.evidence = []
    return review(state, cycle, operation, context)
  }
  const checks = f.dependencies.checks
  f.dependencies.checks = async (...args) => {
    if ((await f.store.read()).cycles.at(-1)?.kind === 'targeted')
      throw new Error('Temporary prerequisite outage')
    return checks(...args)
  }
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const blocked = await f.store.read()
  assert.equal(blocked.cycles.at(-1)?.completed, false)
  assert.equal(blocked.schedule.queue[0]?.action, 'verify')
  f.dependencies.checks = checks
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.deepEqual(resumed.cycles.map(c => c.kind), ['initial_full', 'targeted'])
  assert.equal(resumed.cycles[1].activity?.observations, 'reused')
  assert.equal(resumed.report?.readiness, 'verified')
  assert.deepEqual(resumed.report?.problems, [])
  assert.equal(resumed.invocations.filter(i => i.kind === 'repair').length, 0)
})

test('evidence-review gaps do not become duplicate failure steps', async t => {
  const f = await manualFixture(t)
  const record = await f.store.read()
  assert.ok(record.report)
  const report = record.report
  const evidence = report.criteria[0].evidence[0]
  evidence.outcome = 'likely-fail'
  evidence.expected = 'Holding Left moves the paddle left.'
  report.readiness = 'needs_manual_confirmation'
  report.unresolved = [evidence.obligationId, `review:evidence:${evidence.obligationId}`, 'problem:1']
  report.problems = ['Browser evidence review incomplete: Keyboard delivery could not be confirmed.']
  const original = structuredClone(report)
  assert.deepEqual(reviewFailures(record).map(f => f.id), [evidence.obligationId])
  const dashboard = projectDashboardState({ domain: f.state,
    metadata: { epicId: f.state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
    boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' }, events: [], agentProfiles: [], verificationRecord: record,
  }).actionRequired
  assert.deepEqual(dashboard?.failureReviewItems?.map(i => i.text), ['Holding Left moves the paddle left.'])
  assert.doesNotMatch(dashboard?.message ?? '', /contradiction|suspicion/)
  assert.deepEqual(report, original)
})

const layoutFinding = (id: string, message: string) => ({
  id, severity: 'major' as const, category: 'layout', file: 'src/styles.css', message,
  failureScenario: 'Canvas is distorted after resize', requiredFix: 'Preserve FIT geometry',
  affectedPaths: ['src/styles.css'], repairPaths: ['src/styles.css'],
})

test('a finding repair rechecks the stale criterion without undoing the fix or charging another attempt', async t => {
  const f = await fixture(t, 1)
  const file = path.join(f.root, 'candidate.txt')
  await fs.writeFile(file, 'grid')
  f.record.initialImplementation = { summary: 'Grid centering', checks: [] }
  await f.store.write(f.record)
  f.dependencies.createFindingId = () => 'layout'
  const review = f.dependencies.review
  const histories: string[] = []
  f.dependencies.review = async (state, cycle, operation, context) => {
    histories.push(operation.taskHistory ?? '')
    if (cycle.kind === 'initial_full') return { state, result: {
      passed: false, summary: 'Canvas offset', acceptanceCriteria: [], reconciliation: [],
      findings: [layoutFinding('new:1', 'Conflicting centering rules')],
    } }
    return review(state, cycle, operation, context)
  }
  const repairs: string[] = []
  f.dependencies.repair = async (state, _feedback, operation) => {
    assert.ok(operation.repair)
    const invocation = operation.repair.record.invocations.at(-1)
    assert.ok(invocation)
    repairs.push(operation.taskHistory ?? '')
    const first = repairs.length === 1
    invocation.implementation = implementationNote({
      summary: first ? 'Added flex centering' : 'Removed flex centering',
      checks: ['check-layout'],
    })
    await fs.writeFile(file, first ? 'flex' : 'good')
    return state
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const saved = await f.store.read()
  assert.deepEqual(saved.cycles.map(c => [c.target?.id, c.target?.action, c.candidateRevision]), [
    [undefined, undefined, 0], ['T1:AC1', 'repair', 1], ['review:layout', 'repair', 2],
    ['T1:AC1', 'verify', 2], [undefined, undefined, 2],
  ])
  assert.equal(saved.cycles[3].repairInvocationId, undefined)
  assert.equal(saved.report?.readiness, 'verified')
  assert.equal(saved.report.usage.repairs, 2)
  assert.match(repairs[0], /Grid centering/)
  assert.match(repairs[1], /Added flex centering/)
  assert.match(repairs[1], /Conflicting centering rules/)
  assert.match(histories[1], /Removed flex centering/)
  assert.match(histories[2], /layout resolved Fixture repair completed/)
  const verifier = taskHistory(saved, 'verifier')
  assert.match(verifier, /T1:AC1 .* fail/)
  assert.doesNotMatch(verifier, /Conflicting centering rules|Fixture repair completed|check-layout/)
  assert.match(taskHistory(saved, 'implementer'), /layout resolved Fixture repair completed/)
})

test('implementation history is bounded, redacted and validated on ledger read', async t => {
  const f = await fixture(t)
  const note = implementationNote({ summary: 'token=private ' + 'x'.repeat(12000), checks: ['test password=hidden'] })
  f.record.initialImplementation = note
  assert.doesNotMatch(JSON.stringify(note), /private|hidden/)
  for (let i = 0; i < 20; i++) f.record.invocations.push({
    id: String(i), kind: 'repair', repairItemId: 'item-' + i, at: i, completed: true,
    reason: 'sensitive raw feedback', implementation: note,
  })
  const history = taskHistory(f.record, 'reviewer')
  assert.ok(history.length < 8500)
  assert.match(history, /Earlier entries omitted/)
  assert.match(history, /Revision 20/)
  assert.doesNotMatch(history, /sensitive raw feedback/)
  f.record.invocations[0].implementation = { summary: 'Earlier attempt on this item', checks: [] }
  f.record.invocations.push({ id: 'pending', kind: 'repair', completed: false, at: 21, reason: 'Retry', repairItemId: 'item-0' })
  const repairHistory = taskHistory(f.record, 'implementer')
  assert.match(repairHistory, /Earlier attempt on this item/)
  assert.match(repairHistory, /current revision 20/)
  assert.doesNotMatch(repairHistory, /Revision 21/)
  f.record.invocations[0].implementation = { summary: '', checks: [] }
  await f.store.write(f.record)
  await assert.rejects(f.store.read(), /Invalid implementation history/)
})

test('stable findings reconcile rewording, duplicates and shared fixes before the final full pass', async t => {
  const f = await fixture(t, 3)
  let id = 0
  f.dependencies.createFindingId = () => `layout-${++id}`
  const contexts: string[][] = []
  let focused = 0
  f.dependencies.review = async (state, cycle, _operation, context) => {
    contexts.push(context.findings.map(f => f.id))
    if (cycle.kind === 'initial_full') return { state, result: {
      passed: false, summary: 'Three findings', acceptanceCriteria: [], reconciliation: [], findings: [
        layoutFinding('new:1', 'Sizing override'), layoutFinding('new:2', 'Duplicate sizing override'), layoutFinding('new:3', 'Independent issue'),
      ],
    } }
    if (cycle.kind === 'targeted' && focused++ === 0) return { state, result: {
      passed: false, summary: 'Sizing still broken; duplicate merged', acceptanceCriteria: [],
      findings: [layoutFinding('layout-1', 'Reworded sizing issue')], reconciliation: [
        { id: 'layout-1', disposition: 'open', reason: 'Current CSS still overrides dimensions' },
        { id: 'layout-2', disposition: 'superseded', reason: 'Same override and repair', canonicalId: 'layout-1' },
        { id: 'layout-3', disposition: 'not_assessed', reason: 'Outside focused scope' },
      ],
    } }
    return { state, result: {
      passed: true, summary: 'Current implementation fixes both issues', acceptanceCriteria: [], findings: [],
      reconciliation: context.findings.map(f => ({ id: f.id, disposition: 'resolved', reason: 'Current code inspected', evidence: 'Current stylesheet and bootstrap preserve FIT sizing' })),
    } }
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.deepEqual(contexts, [[], ['layout-1', 'layout-2', 'layout-3'], ['layout-1', 'layout-3'], []])
  assert.deepEqual(record.cycles.map(c => [c.kind, c.target?.id]), [
    ['initial_full', undefined], ['targeted', 'review:layout-1'], ['targeted', 'review:layout-1'], ['final_full', undefined],
  ])
  assert.equal(record.invocations.filter(i => i.kind === 'repair').length, 2)
  assert.equal(record.findings[1].status, 'superseded')
  assert.equal(record.findings[1].canonicalId, 'layout-1')
  assert.equal(record.findingReviews[0].result.findings[0].message, 'Sizing override')
  assert.equal(record.findingReviews[1].result.findings[0].message, 'Reworded sizing issue')
  assert.equal(record.report?.readiness, 'verified')
  assert.equal(record.schedule.finalRequired, false)
  assert.deepEqual(reviewFailures(record), [])
  assert.ok(record.report)
  const markdown = reviewReportMarkdown(record.report, path.join(f.root, 'report.md'))
  assert.match(markdown, /Historical finding layout-2: superseded/)
})

test('invalid focused reconciliation preserves work and resume verifies the charged repair without repeating it', async t => {
  const f = await fixture(t, 1)
  f.dependencies.createFindingId = () => 'layout'
  let invalid = true
  f.dependencies.review = async (state, cycle, _operation, context) => {
    if (cycle.kind === 'initial_full') return { state, result: {
      passed: false, summary: 'Found layout issue', acceptanceCriteria: [], reconciliation: [], findings: [layoutFinding('new:1', 'Sizing issue')],
    } }
    return { state, result: {
      passed: true, summary: 'Fixed', acceptanceCriteria: [], findings: [],
      reconciliation: invalid ? [] : context.findings.map(f => ({ id: f.id, disposition: 'resolved', reason: 'Inspected fix', evidence: 'Current CSS delegates scaling to Phaser' })),
    } }
  }
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const blocked = await f.store.read()
  assert.equal(blocked.findings[0].status, 'open')
  assert.equal(blocked.findingReviews.length, 1)
  assert.equal(blocked.schedule.queue[0].id, 'review:layout')
  assert.equal(blocked.cycles.at(-1)?.completed, false)
  assert.match(blocked.cycles.at(-1)?.problems.find(p => p.stage === 'semantic_review')?.message ?? '', /exactly one disposition/)
  assert.equal(blocked.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(reviewFailures(blocked).filter(f => f.id === 'review:layout').length, 1)
  assert.ok(!reviewFailures(blocked).some(f => f.id === 'review:findings'))
  invalid = false
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.equal(resumed.report?.readiness, 'verified')
  assert.equal(resumed.invocations.filter(i => i.kind === 'repair').length, 1)
  assert.equal(resumed.findings[0].status, 'resolved')
})

test('format 2 ledgers are incompatible and remain unchanged', async t => {
  const f = await fixture(t)
  const serialized = JSON.stringify({ ...f.record, formatVersion: 2 })
  await fs.writeFile(f.store.file, serialized)
  await assert.rejects(f.store.read(), /format: 2; required 5.*No migration/)
  assert.equal(await fs.readFile(f.store.file, 'utf8'), serialized)
})

test('exhausted reports show canonical open findings individually without duplicate historical failures', async t => {
  const f = await fixture(t, 1)
  let id = 0
  f.dependencies.createFindingId = () => `issue-${++id}`
  f.dependencies.review = async (state, cycle, _operation, context) => ({ state, result: cycle.kind === 'initial_full' ? {
    passed: false, summary: 'Two defects with one duplicate', acceptanceCriteria: [], reconciliation: [],
    findings: [layoutFinding('new:1', 'Sizing'), layoutFinding('new:2', 'Same sizing defect'), layoutFinding('new:3', 'Independent offset')],
  } : {
    passed: false, summary: 'Merged duplicate; both defects remain', acceptanceCriteria: [],
    findings: [layoutFinding('issue-1', 'Updated sizing feedback'), layoutFinding('issue-3', 'Independent offset')],
    reconciliation: context.findings.map(f => f.id === 'issue-2'
      ? { id: f.id, disposition: 'superseded' as const, canonicalId: 'issue-1', reason: 'Same override' }
      : { id: f.id, disposition: 'open' as const, reason: 'Defect remains in current code' }),
  } })
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.report?.readiness, 'issues_remaining')
  const semanticFailures = reviewFailures(record).filter(f => f.id.startsWith('review:'))
  assert.deepEqual(semanticFailures.map(f => [f.id, f.actual.split('\n')[0]]), [
    ['review:issue-1', 'Updated sizing feedback'], ['review:issue-3', 'Independent offset'],
  ])
  assert.ok(!record.report?.unresolved.includes('review:issue-2'))
  assert.deepEqual(record.schedule.queue, [])
  assert.deepEqual(record.schedule.deferred.map(i => i.id), ['review:issue-1', 'review:issue-3'])
  assert.equal(record.schedule.finalRequired, false)
  assert.deepEqual(record.invocations.filter(i => i.kind === 'repair').map(i => i.repairItemId), ['review:issue-1', 'review:issue-3'])
})

test('each criterion has three durable repair attempts and exhaustion does not block other criteria', async t => {
  const f = await fixture(t, 3)
  f.record.criteria.push({ id: 'T1:AC2', text: 'Second behavior works' })
  f.plan.criteria = f.record.criteria
  f.plan.obligations[0].execution = shell(assertionCommand('false'))
  f.plan.obligations.push({ id: 'second', criterionId: 'T1:AC2', expected: 'Second behavior works',
    method: 'automated', execution: shell(assertionCommand("require('fs').existsSync('second.txt')")) })
  f.record.plan = f.plan
  await f.store.write(f.record)
  f.dependencies.repair = async (state, feedback) => {
    if (feedback.startsWith('Repair only this work item: T1:AC2 '))
      await fs.writeFile(path.join(f.root, 'second.txt'), 'fixed')
    return state
  }
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.deepEqual(record.report?.usage.repairItems, [
    { id: 'T1:AC1', used: 3, limit: 3 }, { id: 'T1:AC2', used: 1, limit: 3 },
  ])
  assert.equal(record.report?.usage.repairs, 4)
  assert.equal(record.report?.readiness, 'issues_remaining')
  assert.equal(record.report?.criteria[1].status, 'met')
  assert.equal(record.cycles.at(-1)?.kind, 'final_full')
  assert.equal(record.schedule.finalRequired, false)
  assert.deepEqual(record.schedule.deferred.filter(i => i.action === 'repair').map(i => i.id), ['T1:AC1'])
  assert.ok(record.report)
  assert.match(reviewReportMarkdown(record.report, path.join(f.root, 'report.md')), /T1:AC1: 3\/3 repair attempts \(exhausted\)/)
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const resumed = await new VerificationStore(f.store.file, realClock).read()
  assert.equal(resumed.invocations.filter(i => i.kind === 'repair').length, 4)
  await assert.rejects(f.store.charge(resumed, 'repair', 'Still broken', 'T1:AC1'), /exhausted for T1:AC1/)
})

test('check repairs and criterion repairs use separate allowances', async t => {
  const f = await fixture(t, 1)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  const checks = f.dependencies.checks
  let checkFixed = false
  f.dependencies.checks = async (...args) => {
    const checked = await checks(...args)
    if (args[1] === 'fast' && !checkFixed) {
      checked.result.passed = false
      checked.result.checks.push({ name: 'lint', command: 'lint', required: true, passed: false, exitCode: 1,
        durationMs: 1, stdoutPreview: '', stderrPreview: 'Lint defect', findings: [], outputTruncated: false })
    }
    return checked
  }
  const repair = f.dependencies.repair
  f.dependencies.repair = async (state, feedback, operation) => {
    if (feedback.startsWith('Repair only this work item: check:lint ')) {
      checkFixed = true
      return state
    }
    return repair(state, feedback, operation)
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.report?.readiness, 'verified')
  assert.deepEqual(record.invocations.filter(i => i.kind === 'repair').map(i => i.repairItemId), ['check:lint', 'T1:AC1'])
})

for (const failedSuite of ['fast', 'full'] as const) {
  test(`exhausted ${failedSuite} check preserves independent criterion verification and completes the final pass`, async t => {
    let now = 1_000
    const clock: EpicClock = { now: () => new Date(now).toISOString(), nowMs: () => now }
    const f = await fixture(t, 1, clock)
    await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
    const checks = f.dependencies.checks
    const repair = f.dependencies.repair
    let checkBroken = false
    let failedCheckCalls = 0
    f.dependencies.checks = async (...args) => {
      // A fake clock bounds the regression without waiting for the real deadline.
      now += 1_000
      const checked = await checks(...args)
      if (args[1] === failedSuite && checkBroken) {
        failedCheckCalls++
        checked.result.passed = false
        checked.result.checks.push({ name: 'lint', command: 'lint', required: true, passed: false, exitCode: 1,
          durationMs: 1, stdoutPreview: '', stderrPreview: 'Lint defect', findings: [], outputTruncated: false })
      }
      return checked
    }
    f.dependencies.repair = async (state, feedback, operation) => {
      if (feedback.startsWith('Repair only this work item: T1:AC1 ')) {
        checkBroken = true
        return repair(state, feedback, operation)
      }
      return state
    }
    const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    assert.deepEqual(record.invocations.map(i => i.repairItemId), ['T1:AC1', 'check:lint'])
    assert.equal(failedCheckCalls, 3)
    assert.deepEqual(record.cycles.map(c => [c.kind, c.target?.id]), [
      ['initial_full', undefined], ['targeted', 'T1:AC1'], ['targeted', 'check:lint'], ['final_full', undefined],
    ])
    assert.equal(record.schedule.phase, 'done')
    assert.equal(record.schedule.finalRequired, false)
    assert.deepEqual(record.schedule.deferred.map(i => i.id), ['check:lint'])
    assert.equal(record.report?.readiness, 'issues_remaining')
    assert.equal(record.report?.criteria[0].status, 'met')
    assert.equal(record.report?.criteria[0].evidence[0].outcome, 'pass')
    assert.ok((record.report?.usage.remainingMs ?? 0) > 0)

    // A later explicit resume can verify the existing criterion fix once checks recover.
    checkBroken = false
    await runTaskVerification(state, new AbortController().signal, f.dependencies)
    const resumed = await f.store.read()
    assert.equal(resumed.report?.readiness, 'verified')
    assert.equal(resumed.invocations.length, 2)
    assert.deepEqual(resumed.schedule.deferred, [])
  })
}

test('per-item ledger rejects old format and unscoped or over-budget repair usage', async t => {
  const f = await fixture(t, 1)
  const old = JSON.stringify({ ...f.record, formatVersion: 3 })
  await fs.writeFile(f.store.file, old)
  await assert.rejects(f.store.read(), /format: 3; required 5.*No migration/)
  assert.equal(await fs.readFile(f.store.file, 'utf8'), old)
  await f.store.write(f.record)
  await f.store.charge(f.record, 'repair', 'Defect', 'T1:AC1')
  const invalid = structuredClone(f.record)
  delete invalid.invocations[0].repairItemId
  await f.store.write(invalid)
  await assert.rejects(f.store.read(), /repair item identity/)
  invalid.invocations[0].repairItemId = 'T1:AC1'
  invalid.invocations.push({ ...invalid.invocations[0], id: 'extra' })
  await f.store.write(invalid)
  await assert.rejects(f.store.read(), /usage exceeds/)
})

test('multiple failed obligations in one AC share its three attempts', async t => {
  const f = await fixture(t, 3)
  f.plan.obligations[0].execution = shell(assertionCommand('false'))
  f.plan.obligations.push({ ...f.plan.obligations[0], id: 'another-obligation' })
  await f.store.write(f.record)
  f.dependencies.repair = async state => state
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.invocations.filter(i => i.kind === 'repair').length, 3)
  assert.deepEqual(record.report?.usage.repairItems, [{ id: 'T1:AC1', used: 3, limit: 3 }])
  assert.equal(record.report?.criteria[0].status, 'not_met')
})

for (const scenario of ['pass', 'fail', 'broken', 'unchanged', 'weakened', 'write', 'rejected'] as const) {
  test(`broken acceptance command receives one bounded correction (${scenario})`, async t => {
    const f = await fixture(t)
    const obligation = f.plan.obligations[0]
    assert.ok(obligation.execution?.kind === 'shell')
    const valid = obligation.execution.command
    assert.ok(valid)
    const broken = 'node -e "const pattern = new RegExp(String.fromCharCode(91))"'
    obligation.execution = shell(broken)
    await f.store.write(f.record)
    if (scenario === 'fail') await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
    let corrections = 0
    f.dependencies.correctCommand = async (_, prompt, operation, planning) => {
      corrections++
      assert.equal(planning.context.maxSubmissions, 1)
      assert.ok(operation.remainingMs() > 0)
      assert.ok(prompt.includes(executionInstructions))
      assert.match(prompt, /validate_verification_checks/)
      assert.match(prompt, /Invalid regular expression/)
      assert.ok(prompt.includes(JSON.stringify(broken)))
      assert.ok(prompt.includes(obligation.expected))
      if (scenario === 'rejected')
        return {
          role: 'verification-planner', output: '', stderr: '', stdoutLogPath: 'test', exitCode: 0,
          acceptancePlan: {
            exhausted: true,
            submissions: [{ callId: '1', accepted: false, issues: [{
              path: 'obligations[0].execution.command', code: 'invalid_shell_syntax',
              message: 'Unclosed quote in correction.',
            }] }],
          },
        }
      const command = scenario === 'broken' ? 'missing-epic-test-executable' :
        scenario === 'unchanged' ? broken :
        scenario === 'write' ? 'echo bad > candidate.txt && ' + valid : valid
      return {
        role: 'verification-planner', output: '', stderr: '', stdoutLogPath: 'test', exitCode: 0,
        acceptancePlan: {
          plan: { ...f.plan, obligations: [{ ...obligation, execution:shell(command),
            expected: scenario === 'weakened' ? 'Something else' : obligation.expected }] },
          submissions: [{ callId: '1', accepted: true, issues: [] }], exhausted: false,
        },
      }
    }
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    assert.equal(corrections, 1)
    assert.deepEqual(record.plan?.obligations[0].execution, shell(broken))
    assert.equal(await fs.readFile(path.join(f.root, 'candidate.txt'), 'utf8'), 'good')
    assert.equal(record.invocations.filter(i => i.kind === 'repair').length, scenario === 'fail' ? 1 : 0)
    const first = record.cycles[0]
    const artifacts = new Set(first.artifacts.filter(a => a.endsWith('-command.json')))
    assert.equal(artifacts.size, ['unchanged', 'weakened', 'rejected'].includes(scenario) ? 1 : 2)
    if (scenario === 'rejected')
      assert.match(first.evidence[0].actual, /obligations\[0\]\.execution\.command: Unclosed quote in correction/)
    assert.match(JSON.parse(await fs.readFile([...artifacts][0], 'utf8')).stderr, /Invalid regular expression/)
    if (scenario === 'pass' || scenario === 'fail') {
      assert.equal(first.evidence[0].outcome, scenario)
      assert.equal(record.report?.readiness, 'verified')
      assert.ok(record.cycles.every(c => c.evidence[0].reproduction === valid))
    } else {
      assert.equal(record.cycles.length, 1)
      assert.equal(first.evidence[0].outcome, 'inconclusive')
      assert.equal(record.report?.criteria[0].status, 'manual_review_pending')
      assert.equal(record.report?.readiness, 'needs_manual_confirmation')
      assert.equal(record.schedule.phase, 'done')
      await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
      const resumed = await f.store.read()
      assert.equal(corrections, 1)
      assert.equal(resumed.cycles.length, 2)
      assert.equal(resumed.cycles[1].artifacts.some(a => a.endsWith('-command.json')), true)
      assert.equal(resumed.report?.readiness, 'needs_manual_confirmation')
    }
  })
}

test('legacy exit-code-only verification plans are explicitly incompatible', async t => {
  const f = await fixture(t)
  assert.ok(f.plan.obligations[0].execution)
  Reflect.deleteProperty(f.plan.obligations[0].execution, 'commandProtocol')
  await f.store.write(f.record)
  await assert.rejects(f.store.read(), /execution/)
})

test('live criteria follow persisted evidence, retries, repairs and task advancement', async t => {
  const { state, record, plan, store } = await fixture(t)
  assert.ok(state.tasks)
  const task = state.tasks[0]
  task.acceptanceCriteria.push('Second', 'Third', 'Fourth', 'Fifth')
  for (const [i, text] of task.acceptanceCriteria.entries()) {
    if (i > 0) record.criteria.push({ id: 'T1:AC' + (i + 1), text })
  }
  plan.obligations = [...record.criteria, record.criteria[0]].map((criterion, i) => ({
    ...plan.obligations[0], id: 'check' + i, criterionId: criterion.id,
  }))
  record.cycles.push({
    kind: 'initial_full', completed: false, candidateRevision: 0,
    id: 'first', identity: 'first', attempt: 1, evidence: [], evidenceReviews: [],
    problems: [], artifacts: [], state, plan,
  })
  const cycle = record.cycles[0]
  const evidence = (i: number, outcome: AcceptanceEvidence['outcome']): AcceptanceEvidence => ({
    obligationId: plan.obligations[i].id, criterionId: plan.obligations[i].criterionId,
    expected: 'good', actual: outcome, outcome, method: 'automated',
    attempt: 1, identity: 'first', artifacts: [],
  })
  const timestamp = '2026-01-01T00:00:00.000Z'
  const metadata = { epicId: state.epicId, createdAt: timestamp, updatedAt: timestamp }
  const review = (taskId: string, criteriaCompleted: number) => ({
    id: randomUUID(), epicId: state.epicId, timestamp, type: 'task_review_completed',
    stage: 'finalizing_report' as const, payload: { taskId, criteriaCompleted, criteriaTotal: 5 },
  })
  const input = {
    metadata, agentProfiles: [],
    events: [review('previous', 5), review('previous', 2)],
    domain: { ...state, currentTaskIndex: 1, tasks: [{ ...task, id: 'previous' }, task] },
  }
  async function refresh() {
    await store.write(record)
    return projectDashboardState({
      ...input, verificationRecord: await store.read(),
      boundary: { stage: 'verifying_acceptance', wait: 'active' },
    })
  }
  cycle.evidence.push(evidence(0, 'pass'))
  assert.deepEqual((await refresh()).currentTask?.criteria, {
    passed: 0, failed: 0, inconclusive: 0, total: 5,
  })
  cycle.evidence.push(evidence(1, 'pass'), evidence(2, 'fail'),
    evidence(3, 'inconclusive'), evidence(4, 'pass'), evidence(5, 'inconclusive'))
  const mixed = await refresh()
  assert.deepEqual(mixed.currentTask?.criteria, { passed: 2, failed: 1, inconclusive: 2, total: 5 })
  assert.equal(mixed.epic.criteria.completed, 4)
  cycle.completed = true
  record.cycles.push({
    ...cycle, kind: 'targeted', id: 'retry', identity: 'retry', attempt: 2,
    target: { kind: 'criterion', id: 'T1:AC3', action: 'verify', feedback: 'retry' },
    completed: false, evidence: [],
  })
  assert.deepEqual((await refresh()).currentTask?.criteria, mixed.currentTask?.criteria)
  record.cycles[1].evidence.push({ ...evidence(2, 'pass'), identity: 'retry', attempt: 2 })
  assert.equal((await refresh()).epic.criteria.completed, 5)
  record.cycles[1].invalidated = 'candidate changed'
  assert.equal((await refresh()).epic.criteria.completed, 2)
  delete record.cycles[1].invalidated
  record.invocations.push({ kind: 'repair', id: 'new', at: 1, completed: false, reason: 'fix', repairItemId: 'T1:AC3' })
  assert.equal((await refresh()).epic.criteria.completed, 2)
  record.cycles[1].completed = true
  record.report = constructReviewReport(record, 'retry', 0)
  assert.deepEqual(criteriaProgress(task, 'awaiting_task_review', record), {
    passed: 3, failed: 0, inconclusive: 2, total: 5,
  })
  const resumed = projectDashboardState({
    ...input, verificationRecord: record, activeOperation: true,
    boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' },
  })
  assert.equal(resumed.currentTask?.status, 'in-progress')
  assert.equal(resumed.actionRequired, undefined)
  assert.equal(resumed.epic.status, 'in-progress')
  assert.equal(resumed.epic.tasks.completed, 1)
  assert.equal(resumed.epic.criteria.completed, 2)
  const completed = projectDashboardState({
    ...input, events: [...input.events, review(task.id, 3)],
    boundary: { stage: 'completed', wait: 'terminal' }, completedAt: timestamp,
  })
  assert.deepEqual(completed.epic.criteria, { completed: 5, total: 10, percent: 50 })
})

for (const corrected of [true, false]) {
  test(`disputed failure uses one correction and requires fresh evidence (corrected ${corrected})`, async t => {
    const f = await fixture(t)
    const obligation = f.plan.obligations[0]
    assert.ok(obligation.execution?.kind === 'shell')
    const valid = obligation.execution.command
    const broken = String.raw`node -e 'const ok=/^\\w+$/.test(require("fs").readFileSync("candidate.txt","utf8"));console.log(JSON.stringify({outcome:ok?"pass":"fail", observation:"word check"}));process.exitCode=ok?0:10'`
    obligation.execution = shell(broken)
    await f.store.write(f.record)
    const evidence = 'Double escaping matches a literal backslash. Reading candidate.txt directly yielded good.'
    f.dependencies.repair = async (state, feedback, { repair }) => {
      assert.ok(repair)
      assert.deepEqual(reportableCommands(repair), [obligation.id])
      assert.match(feedback, /suspectedFaultyProbe/)
      const invocation = repair.record.invocations.find(i => i.id === repair.invocationId)
      assert.ok(invocation)
      invocation.implementation = implementationNote({
        summary: 'No code changes', checks: ['Read candidate.txt'],
        suspectedFaultyProbe: { obligationId: obligation.id, evidence },
      })
      return state
    }
    const prompts: string[] = []
    f.dependencies.correctCommand = async (_, prompt) => {
      prompts.push(prompt)
      return {
        role: 'verification-planner', output: '', stderr: '', stdoutLogPath: 'test', exitCode: 0,
        acceptancePlan: {
          plan: { ...f.plan, obligations: [{ ...obligation, execution:shell(corrected ? valid : broken) }] },
          submissions: [{ callId: '1', accepted: true, issues: [] }], exhausted: false,
        },
      }
    }
    await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].includes(evidence))
    assert.ok(prompts[0].includes(obligation.expected))
    assert.equal(record.invocations.length, 1)
    assert.deepEqual(record.plan?.obligations[0].execution, shell(broken))
    assert.deepEqual(record.cycles.map(c => c.evidence[0].outcome),
      corrected ? ['fail', 'pass', 'pass'] : ['fail', 'inconclusive', 'inconclusive'])
    assert.equal(record.report?.readiness, corrected ? 'verified' : 'needs_manual_confirmation')
    if (corrected) assert.equal(record.cycles[2].evidence[0].reproduction, valid)
  })
}

async function projectChangeFixture(t: TestContext) {
  const f = await fixture(t, 0)
  const git = (...args: string[]) => exec('git', args, { cwd: f.root })
  await fs.writeFile(path.join(f.root, '.gitignore'), 'node_modules/\n')
  await git('add', '.')
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'baseline')
  f.state.taskBaselineSha = (await git('rev-parse', 'HEAD')).stdout.trim()
  await fs.mkdir(path.join(f.root, 'public'))
  await fs.writeFile(path.join(f.root, 'public/favicon.svg'), '<svg/>')
  f.plan.fileHints = { changed: ['candidate.txt'], unchanged: ['.gitignore'], new: ['missing.txt'] }
  f.plan.obligations = [
    { id: 'scope', criterionId: 'T1:AC1', expected: 'Only relevant changes', method: 'project_changes', changeCheck: 'scope' },
  ]
  await f.store.write(f.record)
  return f
}

test('project changes exclude epic artifacts and accept a reviewed repair outside anticipated paths', async t => {
  const f = await projectChangeFixture(t)
  const review = f.dependencies.review
  f.dependencies.review = async (...args) => {
    const result = await review(...args)
    result.result.acceptanceCriteria.push({ criterion: 'T1:AC1', status: 'met', evidence: 'Favicon fixes the smoke finding.' })
    return result
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const { report, cycles } = await f.store.read()
  assert.equal(report?.readiness, 'verified')
  assert.deepEqual(cycles[0].plan?.fileHints, f.plan.fileHints)
  assert.deepEqual(summarizeVerificationCycle(cycles[0]).fileHints, f.plan.fileHints)
  const hints = JSON.stringify(f.plan.fileHints)
  assert.ok(implementerTask(f.state, 'Plan', '', '', f.plan.fileHints).includes(hints))
  assert.ok(browserVerificationPrompt(f.plan, []).includes(hints))
  assert.deepEqual(cycles[0].evidence.map(e => e.outcome), ['pass'])
  const artifact = JSON.parse(await fs.readFile(cycles[0].evidence[0].artifacts[0], 'utf8'))
  assert.deepEqual(artifact.snapshot.changes, [{ path: 'public/favicon.svg', kind: 'create' }])
  assert.match(artifact.actual, /Favicon fixes/)
})

test('deviations from every file hint remain advisory and never trigger repair', async t => {
  const f = await projectChangeFixture(t)
  await fs.appendFile(path.join(f.root, '.gitignore'), 'dist/\n')
  const review = f.dependencies.review
  f.dependencies.review = async (...args) => {
    const response = await review(...args)
    response.result.acceptanceCriteria.push({ criterion: 'T1:AC1', status: 'met', evidence: 'Required generated output and favicon.' })
    return response
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const { cycles, report } = await f.store.read()
  assert.equal(report?.readiness, 'verified')
  assert.deepEqual(cycles[0].evidence.map(e => e.obligationId), ['scope'])
  assert.match(cycles[0].evidence[0].actual, /\.gitignore/)
  assert.ok(!f.calls.includes('repair'))
})

test('saved restrictive file checks are incompatible and never converted to hints', async t => {
  const f = await projectChangeFixture(t)
  Object.assign(f.plan.obligations[0], { changeCheck: 'only', paths: ['src'] })
  await f.store.write(f.record)
  await assert.rejects(f.store.read(), /Incompatible project_changes check.*only/)
})

test('semantic review can reject unrelated changes even when the file hints predict them', async t => {
  const f = await projectChangeFixture(t)
  f.plan.fileHints = { new: ['public/favicon.svg'] }
  await f.store.write(f.record)
  const review = f.dependencies.review
  f.dependencies.review = async (...args) => {
    const response = await review(...args)
    response.result.acceptanceCriteria.push({ criterion: 'T1:AC1', status: 'not_met', evidence: 'The new favicon is unrelated to the requested change.' })
    return response
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const { cycles, report } = await f.store.read()
  assert.equal(cycles[0].evidence[0].outcome, 'fail')
  assert.equal(report?.readiness, 'issues_remaining')
})

test('missing scope assessment requires another review and cannot pass on Git evidence alone', async t => {
  const f = await projectChangeFixture(t)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const { cycles, report } = await f.store.read()
  assert.notEqual(report?.readiness, 'verified')
  assert.equal(cycles[1].kind, 'targeted')
  assert.equal(f.calls.filter(c => c === 'review').length, 2)
  assert.ok(!f.calls.includes('repair'))
})

test('saved generated Git change commands are diagnosed without migration', async t => {
  const f = await fixture(t)
  f.plan.obligations[0].execution = shell('node -e \'require("child_process").execFileSync("git",["status","--short"])\'')
  await f.store.write(f.record)
  await assert.rejects(f.store.read(), /Incompatible Git change command.*project_changes/)
})

test('source batch retries once, repairs one contradiction and reuses a reliable Node correction', async (t) => {
  const f = await fixture(t)
  const scene = path.join(f.root, 'scene.js')
  await fs.writeFile(
    scene,
    'background(this.scale.width)\npaddle(this.scale.width/2)\nball(480)'
  )
  const source = {
    criterionId: 'T1:AC1',
    method: 'source_review' as const,
    expected: 'Initial x derives from width.',
  }
  f.plan.obligations = [
    { ...source, id: 'ball', question: 'Trace width to the ball.' },
    { ...source, id: 'paddle', question: 'Trace width to the paddle.' },
    {
      id: 'html',
      criterionId: 'T1:AC1',
      method: 'static',
      expected: 'Scene exists',
      execution: { kind: 'node', source: 'throw Error("broken probe")' },
    },
  ]
  await f.store.write(f.record)
  let calls = 0
  f.dependencies.reviewSource = async (_, request) => {
    assert.deepEqual(
      request.obligations.map((o) => o.id),
      ['ball', 'paddle']
    )
    if (++calls === 1) return { results: [] }
    const broken = (await fs.readFile(scene, 'utf8')).includes('480')
    return {
      results: request.obligations.map((o) => {
        const fail = broken && o.id === 'ball'
        return {
          obligationId: o.id,
          outcome: fail ? 'fail' : 'pass',
          explanation: fail
            ? 'The ball uses a fixed x of 480.'
            : 'The position uses half the active width.',
          references: [{ path: 'scene.js', startLine: 1, endLine: 3 }],
        }
      }),
    }
  }
  let corrections = 0
  f.dependencies.correctCommand = async () => {
    corrections++
    return {
      role: 'verification-planner',
      output: '',
      stderr: '',
      stdoutLogPath: 'test',
      exitCode: 0,
      acceptancePlan: {
        submissions: [{ callId: '1', accepted: true, issues: [] }],
        exhausted: false,
        plan: {
          ...f.plan,
          obligations: [
            {
              ...f.plan.obligations[2],
              execution: {
                kind: 'node',
                source:
                  'return {passed:fs.existsSync("scene.js"),observation:"checked scene.js"}',
              },
            },
          ],
        },
      },
    }
  }
  f.dependencies.repair = async (state, feedback) => {
    assert.match(feedback, /scene.js:1-3/)
    await fs.writeFile(
      scene,
      'const center=scale=>scale.width/2\npaddle(center(this.scale))\nball(center(this.scale))'
    )
    return state
  }
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const record = await f.store.read()
  assert.equal(
    record.report?.readiness,
    'verified',
    JSON.stringify(record.report?.problems)
  )
  assert.equal(calls, 4)
  assert.equal(corrections, 1)
  assert.deepEqual(
    record.invocations.map((i) => i.kind),
    ['infrastructure', 'repair']
  )
  assert.deepEqual(
    record.cycles.map((c) => c.kind),
    ['initial_full', 'targeted', 'final_full']
  )
  assert.equal(record.cycles[0].commandCorrections?.[0].execution?.kind, 'node')
  const [before, after] = record.cycles.map((c) =>
    c.evidence.filter((e) => e.source)
  )
  assert.deepEqual(
    before.map((e) => e.outcome),
    ['fail', 'pass']
  )
  assert.deepEqual(before[0].artifacts, before[1].artifacts)
  assert.notEqual(
    before[0].source?.references[0].digest,
    after[0].source?.references[0].digest
  )
  await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  assert.equal(corrections, 1)
  assert.equal(calls, 5)
})

test('approval rejects stale citations while history stays readable', async (t) => {
  const f = await fixture(t)
  f.plan.obligations = [
    {
      id: 'scene',
      criterionId: 'T1:AC1',
      method: 'source_review',
      expected: 'Center derives from width.',
      question: 'Trace the width to center.',
    },
  ]
  const file = path.join(f.root, 'scene.js')
  await fs.writeFile(file, 'const center=width/2')
  await f.store.write(f.record)
  f.dependencies.reviewSource = async () => ({
    results: [
      {
        obligationId: 'scene',
        outcome: 'pass',
        explanation: 'Center uses width/2.',
        references: [{ path: 'scene.js', startLine: 1, endLine: 1 }],
      },
    ],
  })
  const state = await runTaskVerification(
    f.state,
    new AbortController().signal,
    f.dependencies
  )
  const checklist = (await f.store.read()).manualReviews.at(-1)
  assert.ok(checklist)
  await decideTask(
    state,
    {
      kind: 'update_manual_review',
      identity: checklist.identity,
      reportId: checklist.reportId,
      itemId: checklist.items[0].id,
      status: 'passed',
      observation: 'Inspected scene.',
      reason: 'Checked.',
    },
    realClock
  )
  await fs.writeFile(file, 'const center=480')
  await assert.rejects(
    decideTask(state, { kind: 'approve' }, realClock),
    /Stale source reference/
  )
  assert.equal((await f.store.read()).decisions.length, 0)
})

test('interrupted source review cannot submit late evidence or trigger repair', async (t) => {
  const f = await fixture(t)
  const controller = new AbortController()
  f.plan.obligations = [
    {
      id: 'source',
      criterionId: 'T1:AC1',
      method: 'source_review',
      expected: 'Uses candidate',
      question: 'Trace candidate input.',
    },
  ]
  await f.store.write(f.record)
  f.dependencies.reviewSource = async () => {
    controller.abort()
    return {
      results: [
        {
          obligationId: 'source',
          outcome: 'fail',
          explanation: 'No consumer.',
          references: [{ path: 'candidate.txt', startLine: 1, endLine: 1 }],
        },
      ],
    }
  }
  await runTaskVerification(f.state, controller.signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.cycles[0].completed, false)
  assert.equal(record.cycles[0].evidence[0].gap, 'not_attempted')
  assert.equal(record.invocations.length, 0)
})

for (const contents of ['installed', 'malformed']) {
  test('exhausted correction reruns the missing record assertion for ' + contents, async t => {
    const f = await fixture(t, 0)
    const obligation = f.plan.obligations[0]
    obligation.expected = 'The installation record contains installed'
    obligation.execution = { kind: 'node', source: "const text=fs.readFileSync('record.txt','utf8');return {passed:text==='installed',observation:text}" }
    await f.store.write(f.record)
    let corrections = 0
    f.dependencies.correctCommand = async () => {
      corrections++
      return {
        role: 'verification-planner', output: '', stderr: '', stdoutLogPath: 'test', exitCode: 0,
        acceptancePlan: {
          plan: { ...f.plan, obligations: [{ ...obligation, execution: {kind:'node', source:"const text=fs.readFileSync('./record.txt','utf8');return {passed:text==='installed',observation:'Record '+text}" } }] },
          submissions: [{ callId: '1', accepted: true, issues: [] }], exhausted: false,
        },
      }
    }
    const review = f.dependencies.review
    f.dependencies.review = async (...args) => {
      const result = await review(...args)
      result.result.acceptanceCriteria.push({criterion: obligation.criterionId, status:'met', evidence:'Reviewer accepted installation'})
      return result
    }
    const paused = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
    const first = (await f.store.read()).report
    assert.match(first?.criteria[0].evidence[0].actual ?? '', /ENOENT/)
    assert.equal(first?.criteria[0].evidence[0].failure, 'verification')
    assert.match(first?.disagreements?.[0] ?? '', /good inconclusive/)
    await fs.writeFile(path.join(f.root, 'record.txt'), contents)
    await runTaskVerification(paused, new AbortController().signal, f.dependencies)
    const next = await f.store.read()
    const result = next.report?.criteria[0].evidence[0]
    assert.ok(result)
    assert.equal(corrections, 1)
    assert.equal(result.outcome, contents === 'installed' ? 'pass' : 'fail')
    assert.equal(result.actual, 'Record ' + contents)
    assert.notEqual(result.artifacts[0], first?.criteria[0].evidence[0].artifacts[0])
    assert.equal(JSON.parse(await fs.readFile(result.artifacts[0], 'utf8')).actual, result.actual)
    assert.equal(next.report?.readiness, contents === 'installed' ? 'verified' : 'issues_remaining')
    assert.equal(next.report?.disagreements?.length, contents === 'installed' ? 0 : 1)
    if (contents === 'malformed') assert.equal(next.schedule.deferred[0].action, 'repair')
  })
}

test('verification surfaces errors reading present package metadata', async t => {
  const f = await fixture(t)
  const lock = path.join(f.root, 'node_modules', '.package-lock.json')
  await fs.mkdir(path.dirname(lock))
  await fs.symlink(lock, lock)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  assert.match((await f.store.read()).report?.problems.join(' ') ?? '', /ELOOP/)
})

for (const change of ['none', 'candidate', 'artifact', 'deleted artifact', 'environment', 'plan', '.package-lock.json', '.modules.yaml']) {
  test('interrupted review validates checkpoint with change to ' + change, async t => {
    const f = await fixture(t, 0)
    const modules = path.join(f.root, 'node_modules')
    await fs.mkdir(modules)
    const metadata = change.startsWith('.') ? path.join(modules, change) : undefined
    if (metadata) await fs.writeFile(metadata, 'before')
    const controller = new AbortController()
    const paused = await runTaskVerification(f.state, controller.signal, {
      ...f.dependencies,
      review: async () => {
        controller.abort(new Error('Interrupted review'))
        throw controller.signal.reason
      },
    })
    const record = await f.store.read()
    const artifact = record.cycles[0].evidence[0].artifacts[0]
    if (change === 'candidate') await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
    if (change === 'artifact') await fs.appendFile(artifact, ' ')
    if (change === 'deleted artifact') await fs.unlink(artifact)
    if (metadata) await fs.writeFile(metadata, 'after')
    if (change === 'environment') f.dependencies.maxOutputBytes++
    if (change === 'plan') {
      assert.ok(record.plan)
      record.plan.obligations[0].expected = 'Revised expectation'
      await f.store.write(record)
    }
    await runTaskVerification(paused, new AbortController().signal, f.dependencies)
    const resumed = await f.store.read()
    assert.equal(resumed.report?.readiness, change === 'candidate' ? 'issues_remaining' : 'verified')
    assert.equal(resumed.report?.cycle?.activity?.fast, change === 'none' ? 'reused' : 'fresh')
    assert.equal(resumed.report?.cycle?.activity?.aggregation, 'fresh')
    assert.equal(resumed.report?.criteria[0].evidence[0].artifacts[0] === artifact, change === 'none')
    assert.equal(f.calls.filter(call => call === 'fast').length, change === 'none' ? 1 : 2)
  })
}

test('required file absence requests repair while access errors stay blocked', async t => {
  const f = await fixture(t, 1)
  const obligation = f.plan.obligations[0]
  obligation.execution = {kind:'node',source:`try { const data=fs.readFileSync('record.txt','utf8'); return {passed:data==='ok',observation:data} }
    catch(e){if(e.code!=='ENOENT')throw e; return {passed:false,observation:'Missing record.txt'}}`}
  await f.store.write(f.record)
  f.dependencies.repair = async (state, feedback) => {
    assert.match(feedback, /Missing record.txt/)
    await fs.writeFile(path.join(f.root,'record.txt'),'ok')
    return state
  }
  await runTaskVerification(f.state,new AbortController().signal,f.dependencies)
  const record = await f.store.read()
  assert.equal(record.cycles[0].evidence[0].failure,'deliverable')
  assert.equal(record.report?.readiness,'verified')
  assert.equal(record.report?.usage.repairs,1)
  assert.ok(record.plan)
  record.plan.version++
  record.plan.obligations[0].execution = {kind:'node', source:"throw Object.assign(new Error('Access denied'), {code:'EACCES'})"}
  await f.store.write(record)
  await runTaskVerification(f.state,new AbortController().signal,f.dependencies)
  const blocked = await f.store.read()
  assert.equal(blocked.report?.criteria[0].evidence[0].failure,'infrastructure')
  assert.ok(blocked.cycles.every(c => !c.commandCorrections))
  assert.equal(blocked.report?.usage.repairs,1)
})

test('interruption spends the correction once and permits a fresh original measurement', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  await fs.unlink(path.join(f.root, 'candidate.txt'))
  let corrections = 0
  f.dependencies.correctCommand = async () => {
    corrections++
    controller.abort(new Error('Interrupted planner'))
    throw controller.signal.reason
  }
  const paused = await runTaskVerification(f.state, controller.signal, f.dependencies)
  const first = await f.store.read()
  assert.equal(first.cycles[0].commandCorrections?.length, 1)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'good')
  await runTaskVerification(paused, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.equal(corrections, 1)
  assert.equal(resumed.report?.readiness, 'verified')
  assert.equal(resumed.report?.criteria[0].evidence[0].artifacts.length, 1)
})

test('browser crash replaces the disconnected scope using the infrastructure allowance', async t => {
  const f = await fixture(t)
  const port = await availablePort()
  await fs.writeFile(path.join(f.root, 'counter.html'), '<main>Ready</main>')
  const state = { ...f.state, devServer: {
    command: process.execPath,
    args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
    url: 'http://127.0.0.1:' + port + '/', readySelector: 'main',
  } }
  assert.ok(state.tasks)
  state.tasks[0].requiredChecks.push('browser-smoke')
  let opens = 0
  const open = BrowserExecution.open
  t.mock.method(BrowserExecution, 'open', async (input: Parameters<typeof open>[0]) => {
    const scope = await open(input)
    if (++opens === 1) await scope.browser.close()
    return scope
  })
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(opens, 2)
  assert.equal(record.report?.readiness, 'verified')
  assert.equal(record.report?.usage.infrastructure, 1)
  assert.equal(record.report?.usage.repairs, 0)
  assert.match(record.invocations[0].reason, /closed/i)
})

test('review completed at the deadline resumes at aggregation', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  const review = f.dependencies.review
  const paused = await runTaskVerification(f.state, controller.signal, {
    ...f.dependencies,
    review: async (...args) => {
      const result = await review(...args)
      controller.abort(new Error('Deadline after review'))
      return result
    },
  })
  assert.equal((await f.store.read()).report?.cycle?.activity?.aggregation, 'interrupted')
  await runTaskVerification(paused, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.deepEqual(f.calls, ['fast', 'full', 'review'])
  assert.equal(record.report?.cycle?.activity?.semantic_review, 'reused')
  assert.equal(record.report?.cycle?.activity?.aggregation, 'fresh')
  assert.equal(record.findingReviews.length, 1)
  assert.equal(record.report?.readiness, 'verified')
})

test('changed candidate invalidates a completed pass awaiting queue processing', async t => {
  const f = await fixture(t, 0)
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  record.schedule.phase = 'initial_full'
  delete record.schedule.processedCycleId
  await f.store.write(record)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.match(resumed.cycles[0].invalidated ?? '', /changed/)
  assert.equal(resumed.report?.readiness, 'issues_remaining')
  assert.equal(resumed.report?.criteria[0].evidence[0].outcome, 'fail')
})

test('one reviewed repair group charges each member and rechecks visual and architectural requirements independently', async t => {
  const f = await fixture(t, 2)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  f.dependencies.createFindingId = () => 'ownership'
  const review = f.dependencies.review
  const finding = layoutFinding('new:1', 'Forced CSS bypasses Phaser sizing ownership')
  f.dependencies.review = async (state, cycle, operation, context) => {
    if (cycle.kind === 'initial_full') {
      assert.deepEqual(context.repairCandidates, ['T1:AC1'])
      return { state, result: {
        passed: false, summary: 'Layout and ownership', findings: [finding], reconciliation: [], acceptanceCriteria: [],
        repairGroups: [{ ids: ['T1:AC1', 'review:new:1'], rationale: 'Shared sizing cause', constraints: 'Preserve pointer transforms' }],
      } }
    }
    if (cycle.additionalTargets) {
      assert.equal(cycle.evidence[0].outcome, 'pass')
      assert.equal(context.targetId, 'ownership')
      return { state, result: {
        passed: false, summary: 'Looks correct but bypasses Phaser', findings: [{ ...finding, id: 'ownership' }],
        reconciliation: [{ id: 'ownership', disposition: 'open', reason: 'CSS override remains' }], acceptanceCriteria: [],
      } }
    }
    return review(state, cycle, operation, context)
  }
  const repair = f.dependencies.repair
  f.dependencies.repair = async (state, feedback, operation) => {
    if (!f.calls.includes('repair')) assert.match(feedback, /Preserve pointer transforms/)
    else assert.match(feedback, /Explain why the previous change failed/)
    return repair(state, feedback, operation)
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.report?.readiness, 'verified')
  assert.deepEqual(record.invocations.map(i => [i.repairItemId, i.additionalRepairIds]), [
    ['T1:AC1', ['review:ownership']], ['review:ownership', undefined],
  ])
  assert.deepEqual(record.report.usage.repairItems.map(i => i.used), [1, 2])
  assert.equal(record.cycles.at(-1)?.kind, 'final_full')
})

test('repeated identical failures escalate with history before a fourth unchanged assignment', async t => {
  const f = await fixture(t, 5)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  f.dependencies.repair = async (state, feedback, operation) => {
    const invocation = operation.repair?.record.invocations.at(-1)
    assert.ok(invocation)
    invocation.implementation = { summary: 'Rejected CSS override', checks: [] }
    f.calls.push(feedback)
    return state
  }
  await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const record = await f.store.read()
  assert.equal(record.invocations.length, 3)
  assert.match(record.invocations[2].reason, /installed source/)
  assert.match(record.invocations[2].reason, /Rejected CSS override/)
  assert.match(record.report?.problems.join(' ') ?? '', /Independent diagnosis required/)
})

test('grouped criteria resume with one charge and retry only the remaining failure', async t => {
  const f = await fixture(t, 2)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  f.record.criteria.push({ id: 'T1:AC2', text: 'Install record exists' })
  f.plan.obligations.push({
    id: 'record', criterionId: 'T1:AC2', expected: 'Install record exists',
    method: 'automated', execution: shell(assertionCommand("require('fs').existsSync('record.txt')")),
  })
  await f.store.write(f.record)
  const review = f.dependencies.review
  let interrupted = false
  f.dependencies.review = async (...args) => {
    const cycle = args[1]
    if (cycle.additionalTargets && !interrupted) throw new Error('Review interrupted')
    const response = await review(...args)
    if (cycle.kind === 'initial_full') response.result.repairGroups = [{
      ids: ['T1:AC1', 'T1:AC2'], rationale: 'Independent files', constraints: 'Retain installation evidence',
    }]
    return response
  }
  const repair = f.dependencies.repair
  f.dependencies.repair = async (state, feedback, operation) => {
    assert.ok(operation.repair)
    if (!interrupted) assert.deepEqual(reportableCommands(operation.repair), ['good', 'record'])
    else await fs.writeFile(path.join(f.root, 'record.txt'), 'recorded')
    return repair(state, feedback, operation)
  }
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const paused = await f.store.read()
  assert.equal(paused.cycles.at(-1)?.completed, false)
  assert.deepEqual(paused.cycles.at(-1)?.evidence.map(e => e.outcome), ['pass', 'fail'])
  interrupted = true
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.equal(resumed.report?.readiness, 'verified')
  assert.deepEqual(resumed.invocations.filter(i => i.kind === 'repair').map(i => i.repairItemId), ['T1:AC1', 'T1:AC2'])
  assert.deepEqual(resumed.report.usage.repairItems.map(i => i.used), [1, 2])
})

test('resuming an interrupted group excludes a dismissed secondary finding', async t => {
  const f = await fixture(t, 2)
  await fs.writeFile(path.join(f.root, 'candidate.txt'), 'bad')
  f.dependencies.createFindingId = () => 'secondary'
  const review = f.dependencies.review
  f.dependencies.review = async (...args) => {
    if (args[1].kind !== 'initial_full') return review(...args)
    return { state: args[0], result: {
      passed: false, summary: 'Two failures', acceptanceCriteria: [], reconciliation: [],
      findings: [layoutFinding('new:1', 'Secondary layout issue')],
      repairGroups: [{ ids: ['T1:AC1', 'review:new:1'], rationale: 'Independent', constraints: 'Preserve layout' }],
    } }
  }
  const repair = f.dependencies.repair
  f.dependencies.repair = async () => { throw new Error('Interrupted group') }
  const state = await runTaskVerification(f.state, new AbortController().signal, f.dependencies)
  const { report } = await f.store.read()
  assert.ok(report)
  assert.deepEqual(report.invocations[0].additionalRepairIds, ['review:secondary'])
  const request = { identity: report.identity, reportId: report.id }
  await decideTask(state, { ...request, kind: 'review_failure', failureId: 'review:secondary',
    disposition: 'false_positive', reason: 'Reviewed separately' }, realClock)
  await decideTask(state, { ...request, kind: 'verify', timeMs: 900_000, reason: 'Continue' }, realClock)
  f.dependencies.repair = async (current, feedback, operation) => {
    assert.doesNotMatch(feedback, /Secondary layout issue|review:secondary/)
    return repair(current, feedback, operation)
  }
  await runTaskVerification(state, new AbortController().signal, f.dependencies)
  const resumed = await f.store.read()
  assert.equal(resumed.invocations[1].additionalRepairIds, undefined)
  assert.equal(resumed.invocations[1].completed, true)
  assert.equal(resumed.report?.readiness, 'verified')
})

for (const scenario of [
  'centered',
  'duplicate viewport',
  'uninspected',
  'backing width',
  'mobile blocked',
  'mobile defect',
  'defect and gap',
] as const) {
  test(`structured case report and repair routing after checkpoint recovery: ${scenario}`, async (t) => {
    const f = await fixture(t, scenario === 'mobile defect' ? 1 : 0)
    const port = await availablePort()
    const html =
      '<style>canvas{display:block;width:300px;margin:auto}@media(width:1024px){canvas{transform:translateX(3px)}}@media(max-width:500px){canvas{transform:translateX(VARpx)}}</style><main>Playable</main><canvas width="600"></canvas>'
    const file = path.join(f.root, 'counter.html')
    await fs.writeFile(
      file,
      html.replace('VAR', scenario.includes('defect') ? '3' : '0')
    )
    const state = {
      ...f.state,
      devServer: {
        command: process.execPath,
        args: [
          path.resolve('tests/fixtures/acceptance-server.mjs'),
          String(port),
        ],
        url: `http://127.0.0.1:${port}/`,
        readySelector: 'main',
      },
    }
    const spec = {
      target: 'Single canvas',
      setup: 'Wait for Playable',
      cases: [
        { id: 'desktop', input: '1280×720' },
        { id: 'mobile', input: '375×667' },
      ],
      procedure: ['Measure rendered center in CSS pixels'],
      evidence: ['offsetPx'],
    }
    const obligation = {
      id: 'layout',
      criterionId: 'T1:AC1',
      method: 'agent_browser' as const,
      expected: 'Absolute horizontal offset <= 2 CSS pixels.',
      specification: spec,
    }
    f.record.plan = { ...f.plan, obligations: [obligation] }
    f.record.infrastructureLimit = 0
    await f.store.write(f.record)
    f.dependencies.explore = async (_state, _plan, operation) => {
      assert.ok(operation.bridge)
      const { url, token } = operation.bridge
      const post = async (endpoint: string, body: unknown) => {
        const response = await fetch(new URL(endpoint, url), {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        })
        const content = await response.text()
        assert.equal(response.status, 200, content)
        return JSON.parse(content)
      }
      const c: import('../pi/extensions/epic/browser-evidence-types.ts').BrowserConclusion =
        {
          obligationId: 'layout',
          outcome: 'pass',
          basis: 'observations',
          explanation: 'Measured offset after resize.',
          limitations: [],
          observations: [],
          evidenceIds: [],
          separateExecutions: 'Each case repeats setup on a fresh page.',
          selfCheck: {
            alternativeExplanation: 'Wrong geometry or viewport',
            counterEvidence:
              'Inspect the recorded viewport and bounds operation',
            wouldPassIfBroken: false,
            reasoning: 'Offset measures horizontal displacement.',
          },
        }
      const results: NonNullable<typeof c.caseResults> = []
      for (const item of spec.cases) {
        const mobile = item.id === 'mobile'
        if (
          (mobile && scenario === 'mobile blocked') ||
          (!mobile && scenario === 'defect and gap')
        ) {
          results.push({
            caseId: item.id,
            outcome: 'inconclusive',
            gap: 'Viewport unavailable',
            evidence: [],
          })
          continue
        }
        const narrow = mobile && scenario !== 'duplicate viewport'
        const width =
          mobile && scenario === 'backing width'
            ? 'canvas.width'
            : 'bounds.width'
        const { probe }: BrowserProbeResponse = await post('/scenario', {
          obligationId: 'layout',
          steps: [
            { action: 'resize', width: 1024, height: 768 },
            {
              action: 'observe',
              expression:
                "document.querySelector('canvas').getBoundingClientRect().left + 150 - innerWidth / 2",
            },
            {
              action: 'inspect',
              expression:
                "Math.abs(document.querySelector('canvas').getBoundingClientRect().left + 150 - innerWidth / 2) <= 2",
            },
            { action: 'text', selector: 'main', value: 'Playable' },
            {
              action: 'resize',
              width: narrow ? 375 : 1280,
              height: narrow ? 667 : 720,
            },
            {
              action: 'observe',
              expression: `(() => {const canvas=document.querySelector('canvas'), bounds=canvas.getBoundingClientRect();return Math.abs(bounds.left+${width}/2-innerWidth/2)})()`,
            },
          ],
        })
        assert.equal(probe.observations[1].value, 3)
        assert.equal(probe.observations[2].passed, false)
        const record = probe.observations.at(-1)
        assert.ok(record && typeof record.value === 'number')
        c.evidenceIds.push(record.id)
        c.observations.push({
          target: 'canvas',
          targetIdentity: 'single canvas',
          evidenceId: record.id,
          property: 'offset',
          value: record.value + ' CSS px',
        })
        results.push({
          caseId: item.id,
          outcome: record.value > 2 ? 'fail' : 'pass',
          evidence: [
            {
              key: 'offsetPx',
              probeId: probe.id,
              evidenceId: record.id,
              property: 'offset',
            },
          ],
        })
      }
      c.caseResults = results
      c.outcome = results.some((r) => r.outcome === 'fail')
        ? 'fail'
        : results.some((r) => r.gap)
          ? 'inconclusive'
          : 'pass'
      if (c.outcome === 'inconclusive') c.gap = 'blocked'
      await post('/conclude', { obligationId: 'layout', conclusion: c })
    }
    const inspect = (
      cycle: Parameters<typeof f.dependencies.reviewEvidence>[1]
    ) => ({
      inspectedObligationIds: ['layout'],
      limitations: [],
      caseInspections: (cycle.evidence[0].conclusion?.caseResults ?? [])
        .filter(
          (item) => scenario !== 'uninspected' || item.caseId !== 'mobile'
        )
        .map((item) => {
          const probe = cycle.probes?.find(
            (p) => p.id === item.evidence[0]?.probeId
          )
          const step = probe?.steps.at(-1)
          const backing =
            step?.action === 'observe' &&
            step.expression.includes('canvas.width')
          const wrongViewport =
            item.caseId === 'mobile' &&
            probe &&
            probe.observations.at(-1)?.viewport?.width !== 375
          return {
            obligationId: 'layout',
            caseId: item.caseId,
            status:
              backing || wrongViewport
                ? ('disputed' as const)
                : ('supported' as const),
            reasoning: backing
              ? 'Used backing width'
              : wrongViewport
                ? 'Repeated desktop viewport'
                : (item.gap ??
                  'Rendered offset under the requested conditions'),
          }
        }),
    })
    const review = f.dependencies.review
    f.dependencies.review = async (...args) => ({
      ...(await review(...args)),
      ...inspect(args[1]),
    })
    const focused = f.dependencies.reviewEvidence
    f.dependencies.reviewEvidence = async (...args) => ({
      ...(await focused(...args)),
      ...inspect(args[1]),
    })
    const repair = f.dependencies.repair
    f.dependencies.repair = async (...args) => {
      await fs.writeFile(file, html.replace('VAR', '0'))
      return repair(...args)
    }
    const interrupted = new AbortController()
    const paused = await runTaskVerification(state, interrupted.signal, {
      ...f.dependencies,
      review: async () => {
        interrupted.abort(new Error('Interrupt before case inspection'))
        throw interrupted.signal.reason
      },
    })
    const before = await f.store.read()
    assert.deepEqual(before.cycles[0].plan?.obligations[0].specification, spec)
    const instructions = browserEvidenceReviewInstructions(before.cycles[0], 'combined')
    assert.ok(instructions.includes(JSON.stringify(spec.cases.map(item => ({
      obligationId: 'layout', caseId: item.id,
    })))))
    assert.equal(
      before.cycles[0].evidence[0].conclusion?.caseResults?.length,
      2
    )
    await runTaskVerification(
      paused,
      new AbortController().signal,
      f.dependencies
    )
    const saved = await f.store.read()
    const report = saved.report
    assert.ok(report)
    assert.equal(saved.cycles[0].activity?.observations, 'reused')
    assert.deepEqual(
      saved.cycles[0].evidence[0].conclusion,
      before.cycles[0].evidence[0].conclusion
    )
    assert.equal(report.usage.repairs, scenario === 'mobile defect' ? 1 : 0)
    const markdown = reviewReportMarkdown(
      report,
      path.join(f.root, 'report.md')
    )
    assert.match(
      markdown,
      /Case desktop .*Expected: Absolute horizontal offset/
    )
    assert.match(markdown, /Case mobile /)
    assert.match(
      markdown,
      /offsetPx: single canvas, offset = .* CSS px \(probe .*, evidence /
    )
    if (['uninspected', 'backing width', 'duplicate viewport'].includes(scenario))
      assert.ok(report.unresolved.includes('review:evidence:layout:mobile'))
    if (scenario === 'mobile defect') {
      assert.match(markdown, /Case mobile .*fail/)
      assert.match(markdown, /offset = 3 CSS px/)
    }
    if (scenario === 'centered' || scenario === 'mobile defect')
      assert.equal(report.readiness, 'verified')
    else if (scenario === 'defect and gap') {
      assert.equal(report.readiness, 'issues_remaining')
      assert.match(markdown, /Case mobile .*fail/)
      assert.match(markdown, /3 CSS px/)
      assert.match(markdown, /Gap: Viewport unavailable/)
    } else {
      assert.equal(report.readiness, 'needs_manual_confirmation')
      assert.match(
        markdown,
        scenario === 'mobile blocked'
          ? /Gap: Viewport unavailable/
          : scenario === 'uninspected'
            ? /missing independent inspection|missing inspection/
            : scenario === 'backing width'
              ? /disputed — Used backing width/
              : /disputed — Repeated desktop viewport/
      )
    }
  })
}

test('interrupted evidence review resumes before asking for fixes to earlier findings', async t => {
  const f = await pendingFinalFixture(t)
  const record = await f.store.read()
  const report = record.report
  assert.ok(report?.cycle?.activity)
  report.usage.remainingMs = 10000
  report.cycle.completed = false
  report.cycle.activity.evidence_review = 'interrupted'
  report.cycle.problems = [{ stage: 'evidence_review', obligationIds: ['good'], message: 'Reviewer submission rejected' }]
  assert.equal(canRepairReviewedTask(record), true)
  const dashboard = () => projectDashboardState({
    domain: f.state,
    metadata: { epicId: f.state.epicId, createdAt: realClock.now(), updatedAt: realClock.now() },
    boundary: { stage: 'awaiting_task_review', wait: 'awaiting-human' },
    events: [], agentProfiles: [], verificationRecord: record,
  }).actionRequired
  const checkpoint = dashboard()
  assert.equal(checkpoint?.title, 'Verification interrupted')
  assert.equal(checkpoint?.verificationStatus, 'Reviewer submission rejected')
  assert.equal(checkpoint?.failureReviewItems, undefined)
  assert.equal(checkpoint?.manualReview, undefined)
  assert.equal(checkpoint?.manualReviewSteps, undefined)
  assert.equal(checkpoint?.actions[0].submissionKind, 'verify')
  assert.equal(checkpoint?.actions[0].manualReview?.reportId, report.id)
  assert.equal(checkpoint?.actions[1].label, 'Review history')
  const markdown = reviewReportMarkdown(report, '/run/reviews/acceptance.md')
  assert.match(markdown, /Verification interrupted/)
  assert.doesNotMatch(markdown, /Continue \(request fixes\)/)
  report.cycle.activity.evidence_review = 'fresh'
  report.cycle.completed = true
  assert.equal(dashboard()?.actions[0].submissionKind, 'grant')
  assert.equal(dashboard()?.failureReviewItems?.length, 1)
})

test('interrupted verification retains current observations and identifies earlier results awaiting revalidation', async t => {
  const { record, state, plan } = await fixture(t)
  assert.ok(state.tasks)
  const task = state.tasks[0]
  task.acceptanceCriteria.push('Second')
  record.criteria.push({ id: 'T1:AC2', text: 'Second' })
  plan.obligations.push({ ...plan.obligations[0], id: 'second', criterionId: 'T1:AC2' })
  const evidence = plan.obligations.map((o): AcceptanceEvidence => ({
    obligationId: o.id, criterionId: o.criterionId, method: o.method, outcome: 'pass',
    expected: o.expected, actual: 'passed', identity: 'full', attempt: 1, artifacts: [],
  }))
  record.cycles.push({
    kind: 'initial_full', completed: true, candidateRevision: 0,
    id: 'full', identity: 'full', attempt: 1, evidence, evidenceReviews: [],
    problems: [], artifacts: [], state, plan,
  })
  const full = record.cycles[0]
  record.cycles.push({
    ...full, kind: 'targeted', id: 'retry', identity: 'retry', attempt: 2,
    plan: { ...plan, obligations: [plan.obligations[0]] },
    evidence: [{ ...evidence[0], identity: 'retry', attempt: 2, outcome: 'fail' }],
  }, {
    ...full, kind: 'targeted', id: 'interrupted', identity: 'interrupted', attempt: 3,
    completed: false, plan: { ...plan, obligations: [plan.obligations[1]] },
    evidence: [], problems: [{ stage: 'interruption', message: 'deadline', obligationIds: [] }],
  })
  const report = () => constructReviewReport(record, 'interrupted', 0)
  const before = structuredClone(record.cycles)
  const same = report()
  assert.deepEqual(same.criteria.map(c => c.status), ['not_met', 'met'])
  assert.deepEqual(same.criteria.map(c => c.evidence[0].identity), ['retry', 'full'])
  assert.ok(same.unresolved.includes('verification:incomplete'))
  assert.ok(same.problems.includes('deadline'))
  assert.equal(same.cycle?.completed, false)
  assert.deepEqual(record.cycles, before)
  const latest = record.cycles[2]
  latest.kind = 'final_full'
  latest.plan = plan
  latest.evidence = [{ ...evidence[0], identity: latest.identity, attempt: 3 }]
  const pending = report()
  assert.deepEqual(pending.criteria.map(c => c.status), ['met', 'met'])
  assert.notEqual(pending.readiness, 'verified')
  assert.equal(pending.cycle?.review, undefined)
  latest.evidence = []
  latest.kind = 'targeted'
  latest.candidateRevision = record.cycles[1].candidateRevision = 1
  record.invocations.push({ kind: 'repair', id: 'fix', at: 1, completed: true, reason: 'fix', repairItemId: 'T1:AC1' })
  record.report = report()
  assert.deepEqual(record.report.criteria.map(c => c.status), ['not_met', 'manual_review_pending'])
  assert.deepEqual(record.report.criteria[1].revalidation, { revision: 0, status: 'met' })
  const markdown = reviewReportMarkdown(record.report, '/run/reviews/acceptance.md')
  assert.match(markdown, /from cycle 2/)
  assert.match(markdown, /Revalidation required/)
  for (const stage of ['verifying_acceptance', 'awaiting_task_review'] as const) {
    assert.deepEqual(criteriaProgress(task, stage, record), {
      passed: 0, failed: 1, inconclusive: 0, recheck: 1, total: 2,
    })
  }
  record.cycles[1].invalidated = 'changed'
  assert.ok(report().criteria.every(c => !c.revalidation && c.status === 'manual_review_pending'))
  delete record.cycles[1].invalidated
  record.cycles[1].plan = { ...plan, version: 2 }
  assert.ok(report().criteria.every(c => !c.revalidation && c.status === 'manual_review_pending'))
})

for (const scenario of ['interrupted', 'changed inputs', 'crash', 'edit during retry'] as const) {
  test(`real browser: obligation retry after ${scenario}`, async t => {
    const f = await fixture(t, 0)
    const port = await availablePort()
    await fs.writeFile(path.join(f.root, 'counter.html'), '<main>Ready</main>')
    const state = { ...f.state, devServer: {
      command: process.execPath,
      args: [path.resolve('tests/fixtures/acceptance-server.mjs'), String(port)],
      url: 'http://127.0.0.1:' + port + '/', readySelector: 'main',
    } }
    const ids = ['defect', 'gap', 'revoked', 'invalid', 'missing']
    f.record.plan = { ...f.plan, obligations: ids.map(id => ({
      id, criterionId: 'T1:AC1', expected: 'Title is visible', method: 'agent_browser' as const,
    })) }
    await f.store.write(f.record)
    const open = BrowserExecution.open
    let scope: BrowserExecution
    t.mock.method(BrowserExecution, 'open', async (input: Parameters<typeof open>[0]) => {
      scope = await open(input)
      return scope
    })
    const requests: string[][] = []
    f.dependencies.explore = async (_state, plan, operation) => {
      assert.ok(operation.bridge)
      const { url, token } = operation.bridge
      requests.push(plan.obligations.map(o => o.id))
      if (requests.length > 1) {
        if (requests.length === 2 && scenario === 'edit during retry')
          await fs.writeFile(path.join(f.root, 'candidate.txt'), 'edited during retry')
        return
      }
      const post = async (endpoint: string, body: unknown) => {
        const response = await fetch(new URL(endpoint, url), {
          method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
        })
        const result = await response.json()
        assert.equal(response.status, 200, JSON.stringify(result))
        return result as AcceptanceEvidence
      }
      const probe = (obligationId: string) => post('/scenario', { obligationId, steps: [
        { action: 'observe', expression: 'document.title', measurement: {
          target: 'document', targetIdentity: 'document', keys: ['title'],
        } },
      ] })
      for (const obligationId of ids.slice(0, -1)) {
        const defect = obligationId === 'defect'
        if (defect) await probe(obligationId)
        const result = await post('/conclude', { obligationId, conclusion: {
          obligationId, outcome: defect ? 'fail' : 'inconclusive',
          gap: defect ? undefined : 'not_attempted', explanation: defect ? 'Empty title' : 'No observation',
          limitations: [], selfCheck: { alternativeExplanation: 'Title could appear later',
            counterEvidence: 'Page ready', wouldPassIfBroken: false, reasoning: 'Read title after readiness' },
        } })
        if (obligationId === 'revoked') await probe(obligationId)
        if (obligationId === 'invalid') await fs.writeFile(result.artifacts[0], '{}')
      }
      if (scenario === 'changed inputs') await fs.writeFile(path.join(f.root, 'candidate.txt'), 'edited')
      if (scenario === 'crash') await scope.browser.close()
      throw new Error('Verifier interrupted before completion')
    }
    await runTaskVerification(state, new AbortController().signal, f.dependencies)
    const record = await f.store.read()
    const first = record.cycles[0]
    const pending = scenario === 'interrupted' || scenario === 'edit during retry' ? ids.slice(2) : ids
    assert.deepEqual(requests.slice(0, 2), [ids, pending])
    assert.deepEqual(first.evidence.map(e => [e.obligationId, e.outcome]),
      scenario === 'interrupted' ? [['defect', 'fail'], ['gap', 'inconclusive']] : [])
    const problem = first.problems.find(p => p.stage === 'browser_exploration')
    assert.deepEqual(problem?.obligationIds, scenario === 'interrupted' ? pending : ids)
    if (scenario === 'edit during retry') assert.match(problem?.message ?? '', /Cannot combine evidence/)
    assert.equal(record.invocations.filter(i => i.kind === 'infrastructure').length, 1)
  })
}
