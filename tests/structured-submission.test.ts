import { draftPlan } from './plan-fixture.ts'
import { renderPlan } from '../pi/extensions/epic/plan-renderer.ts'
import { validatePlanCompleteness } from '../pi/extensions/epic/plan-review.ts'

import test from 'node:test'
import assert from 'node:assert/strict'
import { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'
import {
  checkSubmissionRole,
  resolveSubmission,
  type SubmissionContext,
} from '../pi/extensions/epic/submission-invocation.ts'
import { registerSubmissionTool } from '../pi/extensions/epic/submission-tools.ts'
import { runSubmissionTool, type ScriptedTurn } from './submission-tool-fixture.ts'
import type { TestContext } from 'node:test'

function run(
  t: TestContext,
  submission: SubmissionContext,
  script: ScriptedTurn[]
) {
  const contract = resolveSubmission(submission)
  return runSubmissionTool(
    t,
    script,
    contract.toolName,
    (pi) => registerSubmissionTool(pi, contract),
    new AgentOutputCollector({ submission })
  )
}
const review = {
  passed: true,
  summary: 'Checks passed',
  acceptanceCriteria: [],
  findings: [],
  reconciliation: [],
}
const context = { findings: [], targetId: undefined }
test('verification plan review and implementation review require distinct roles', () => {
  const plan: SubmissionContext = { kind: 'acceptance_plan_review', scope: { mode: 'initial', ids: ['AC1:O1'] } }
  const role = 'verification-plan-reviewer'
  checkSubmissionRole(role, plan)
  assert.throws(() => checkSubmissionRole('reviewer', plan), /Invalid submission context/)
  assert.throws(() => checkSubmissionRole(role, { kind: 'review', context }), /Invalid submission context/)
  assert.throws(() => checkSubmissionRole(role, undefined), /Invalid submission context/)
})

test('acceptance review requires complete inspection and known finding IDs', async t => {
  const ids = ['AC1:O1', 'AC1:O2']
  const kind = 'acceptance_plan_review'
  const finding = {
    id: 'new:1',
    obligationId: ids[0],
    problem: 'The check rejects a required argument.',
    evidence: 'It matches restart() while the task requires restart({}).',
    requiredFix: 'Verify the explicit empty data argument.',
  }
  const value = {
    approved: false,
    summary: 'The restart assertion contradicts the task.',
    inspectedObligationIds: ids,
    reconciliation: [],
    findings: [finding],
  }
  const result = await run(t, { kind, scope: { mode: 'initial', ids } }, [
    [{ ...value, inspectedObligationIds: [ids[0], ids[0]] }],
    [{ ...value, findings: [{ ...finding, obligationId: 'unknown' }] }],
    [value],
  ])
  assert.equal(result.errors.length, 2)
  assert.deepEqual(result.output.submission, { kind, value })
  assert.equal(result.output.failureReason, undefined)
})

test('a reviewer can recover after a rejection and a prose-only stop', async t => {
  const result = await run(t, { kind: 'review', context }, [
    [{ ...review, passed: false }],
    { stopReason: 'stop', text: 'Finished reviewing.' },
    [review],
  ])
  assert.equal(result.errors.length, 1)
  assert.equal(result.reminders.length, 1)
  assert.match(result.reminders[0], /submit_review/)
  assert.equal(result.requests, 3)
  assert.deepEqual(result.output.submission, { kind: 'review', value: review })
  assert.equal(result.output.failureReason, undefined)
})

test('a second omission fails without another reminder or accepting prose', async t => {
  const stop = { stopReason: 'stop', text: JSON.stringify(review) } as const
  const result = await run(t, { kind: 'review', context }, [stop, stop])
  assert.equal(result.requests, 2)
  assert.equal(result.reminders.length, 1)
  assert.equal(result.output.submission, undefined)
  assert.match(result.output.failureReason ?? '', /without a successful submit_review/)
})

for (const stopReason of ['error', 'aborted', 'length'] as const) {
  test(`submission reminder skips ${stopReason}`, async t => {
    const result = await run(t, { kind: 'review', context }, [
      { stopReason, text: 'Interrupted' },
    ])
    assert.equal(result.requests, 1)
    assert.deepEqual(result.reminders, [])
    assert.equal(result.output.submission, undefined)
    assert.ok(result.output.failureReason)
  })
}

test('semantic review rejects invalid verdicts and stops the batch on success', async (t) => {
  const result = await run(t, { kind: 'review', context }, [
    [{ ...review, passed: false }],
    [review, review],
  ])
  assert.equal(result.requests, 2)
  assert.deepEqual(result.reminders, [])
  assert.match(result.errors[0], /remainingCorrections/)
  assert.deepEqual(result.output.submission, { kind: 'review', value: review })
  assert.equal(result.output.failureReason, undefined)
})
test('browser evidence rejects unknown or duplicate IDs and accepts incomplete inspection', async (t) => {
  const assessment = {
    result: review,
    inspectedObligationIds: [], caseInspections: [],
    limitations: ['Image unavailable'],
  }
  const result = await run(
    t,
    { kind: 'browser_evidence_review', context, ids: ['a'], cases: [] },
    [
      [{ ...assessment, inspectedObligationIds: ['b'] }],
      [{ ...assessment, inspectedObligationIds: ['a', 'a'] }],
      [assessment],
    ]
  )
  assert.equal(result.errors.length, 2)
  assert.deepEqual(result.output.submission?.value, assessment)
})
test('review requires the expected tool and acknowledgement', () => {
  const collector = () =>
    new AgentOutputCollector({ submission: { kind: 'review', context } })
  const start = {
    type: 'tool_execution_start',
    toolName: 'submit_review',
    toolCallId: '1',
    args: review,
  }
  const line = (event: unknown) => Buffer.from(JSON.stringify(event) + '\n')
  const c = collector()
  c.append(
    line({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify(review) }],
      },
    })
  )
  assert.match(c.finish().failureReason ?? '', /submit_review/)
  assert.throws(
    () =>
      collector().append(
        line({ ...start, toolName: 'submit_browser_evidence_review' })
      ),
    /Unexpected/
  )
  const session = collector()
  session.append(line(start))
  assert.throws(
    () => session.append(line({ ...start, toolCallId: '2' })),
    /concurrent/
  )
  assert.throws(
    () =>
      session.append(
        line({
          ...start,
          type: 'tool_execution_end',
          isError: false,
          result: { details: { kind: 'submit_plan' } },
        })
      ),
    /acknowledgement/
  )
})

const draft = {
  kind: 'plan',
  mode: 'draft',
  scoutRound: 1,
  maxScoutRounds: 2,
} as const
const ready = { status: 'ready', plan: draftPlan }
const request = {
  status: 'needs_more_context',
  questions: [
    { question: 'Where is metadata stored?', reason: 'Identify the owner.' },
  ],
}
test('Pi corrects malformed plan outcomes and accepts focused questions within the round limit', async (t) => {
  const result = await run(t, draft, [
    [{ status: 'ready', plan: {} }],
    [{ status: 'needs_more_context', questions: [] }],
    [request],
  ])
  assert.equal(result.errors.length, 2)
  assert.deepEqual(result.output.submission?.value, request)
  const last = resolveSubmission({ ...draft, scoutRound: 2 })
  assert.throws(() => last.validate(request))
  assert.throws(() => last.validate('# Implementation Plan'))
  assert.deepEqual(last.validate(ready), ready)
})
test('plan submissions identify each absolute or traversing scope path', () => {
  const contract = resolveSubmission(draft)
  const scope = {
    read: ['src/', '/outside'],
    modify: ['src/../../outside'],
    create: ['C:\\outside'],
    delete: ['`..\\outside`'],
  }
  assert.throws(
    () => contract.validate({ ...ready, plan: { ...draftPlan, scope } }),
    /plan\.scope\.read\[1\].*modify\[0\].*create\[0\].*delete\[0\]/s
  )
  const safe = { ...draftPlan.scope, read: ['./src/', 'src/a..b'] }
  assert.doesNotThrow(() => contract.validate({ ...ready, plan: { ...draftPlan, scope: safe } }))
})

test('plan verification preserves shell continuations in fenced list items', () => {
  const markdown = renderPlan({
    ...draftPlan,
    verification: ['npm test', 'npm run \\' + '\n  lint'],
  })
  assert.ok(
    markdown.includes(
      [
        '## Verification',
        '',
        '- `npm test`',
        '- ```sh',
        '  npm run \\',
        '    lint',
        '  ```',
      ].join('\n')
    )
  )
  assert.ok(validatePlanCompleteness(markdown).valid)
})

test('Pi accepts ready plans and requires revisions to address human instructions', async (t) => {
  const result = await run(t, draft, [[ready]])
  assert.deepEqual(result.output.submission?.value, ready)
  const markdown = renderPlan(draftPlan)
  assert.ok(validatePlanCompleteness(markdown).valid)
  assert.match(markdown, /1\. Add package.json/)
  const revision = resolveSubmission({
    kind: 'plan',
    mode: 'revision',
    current: markdown + '\nR: Document ownership',
  })
  assert.throws(() => revision.validate(request))
  assert.throws(() => revision.validate(ready), /review instruction/)
  assert.doesNotThrow(() =>
    revision.validate({
      ...ready,
      plan: {
        ...draftPlan,
        revisionLog: ['Initial draft', 'Document ownership'],
      },
    })
  )
})
test('Scout receives all range corrections together and resubmits valid excerpts', async (t) => {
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
  const excerpt = {
    path: 'a',
    startLine: 2,
    endLine: 1,
    reason: 'Relevant',
    content: 'text',
  }
  const config = {
    ...excerpt,
    path: 'config.json',
    startLine: 4,
    endLine: 5,
    content: 'first\r\n\r\nthird\r\n',
  }
  const long = { ...excerpt, endLine: 142, content: 'x\n'.repeat(141) }
  const corrected = {
    ...report,
    codeExcerpts: [
      { ...excerpt, endLine: 2 },
      { ...config, endLine: 6 },
      { ...long, endLine: 141, content: 'x\n'.repeat(140) },
    ],
  }
  const result = await run(t, { kind: 'scout_report' }, [
    [{ ...report, risks: [42] }],
    [
      {
        ...report,
        codeExcerpts: [excerpt, config, long, { ...excerpt, endLine: 142 }],
      },
    ],
    [corrected],
  ])
  assert.equal(result.errors.length, 2)
  const [feedback] = JSON.parse(result.errors[1])
  const { issues, remainingCorrections } = JSON.parse(feedback.text)
  assert.equal(remainingCorrections, 1)
  assert.deepEqual(
    issues.map((issue: { path: string }) => issue.path),
    ['codeExcerpts[0]', 'codeExcerpts[1]', 'codeExcerpts[2]', 'codeExcerpts[3]']
  )
  assert.match(issues[0].message, /2–1 is reversed.*Set endLine to 2/)
  assert.match(
    issues[1].message,
    /config.json.*3 lines.*4–5 covers 2 lines.*Set endLine to 6/
  )
  assert.match(issues[2].message, /141 lines.*Split or shorten.*140 lines/)
  assert.match(
    issues[3].message,
    /covers 141 lines.*Reduce the range.*140 lines/
  )
  assert.deepEqual(result.output.submission?.value, corrected)
})
test('review contracts enforce safe paths, nested verdicts and reconciliation before ID assignment', () => {
  const finding = {
    id: 'new:1',
    category: 'bug',
    severity: 'major',
    message: 'Missing metadata',
    failureScenario: 'Build fails',
    requiredFix: 'Add metadata',
    affectedPaths: ['package.json'],
    repairPaths: ['package.json'],
  }
  const invalid = {
    ...review,
    passed: false,
    findings: [{ ...finding, repairPaths: ['../escape'] }],
  }
  const semantic = resolveSubmission({ kind: 'review', context })
  assert.throws(() => semantic.validate(invalid), /unsafe/)
  const evidence = resolveSubmission({
    kind: 'browser_evidence_review',
    cases: [],
    context,
    ids: [],
  })
  assert.throws(
    () =>
      evidence.validate({
        result: invalid,
        limitations: [],
        inspectedObligationIds: [], caseInspections: [],
      }),
    /unsafe/
  )
  const open = {
    id: 'stable',
    feedback: { ...finding, id: 'stable', severity: 'major' as const },
    status: 'open' as const,
    originatingReviewId: 'r',
    latestReviewId: 'r',
  }
  const focused = resolveSubmission({
    kind: 'review',
    context: { findings: [open], targetId: 'stable' },
  })
  assert.throws(() => focused.validate(review), /disposition/)
  assert.throws(
    () =>
      focused.validate({
        ...review,
        reconciliation: [
          { id: 'stable', disposition: 'not_assessed', reason: 'Skipped' },
        ],
      }),
    /Focused/
  )
  const value = { ...review, passed: false, findings: [finding] }
  const range = (lineStart: number, lineEnd: number) => ({
    ...value, findings: [{ ...finding, lineStart, lineEnd }],
  })
  assert.throws(() => semantic.validate(range(0, 1)), /findings\[0\]\.lineStart/)
  assert.throws(() => semantic.validate(range(1, -1)), /findings\[0\]\.lineEnd/)
  assert.throws(() => semantic.validate(range(3, 2)), /findings\[0\]\.lineEnd/)
  assert.throws(
    () => evidence.validate({ result: range(3, 2), limitations: [], inspectedObligationIds: [], caseInspections: [] }),
    /result\.findings\[0\]\.lineEnd/
  )
  assert.doesNotThrow(() => semantic.validate(range(1, 1)))
  assert.deepEqual(semantic.validate(value), value)
  assert.equal(finding.id, 'new:1')
})

test('task policy issues identify the exact check and duplicate task IDs', () => {
  const contract = resolveSubmission({
    kind: 'task_plan',
    availableChecks: [],
    finalAvailableChecks: ['tests'],
    maxSubmissions: 2,
  })
  const task = {
    id: 'a',
    title: 'Metadata',
    objective: 'Add metadata',
    files: { context: [], expectedChanges: [] },
    implementation: ['Add package.json'],
    acceptanceCriteria: ['Metadata exists'],
    manualReviewSteps: ['Inspect metadata'],
    verification: [],
    risks: [],
    requiredChecks: [],
    deferredChecks: ['tests'],
    reason: 'Tests require setup',
  }
  assert.doesNotThrow(() => contract.validate({ tasks: [task, { ...task, id: 'b' }] }))
  assert.throws(
    () => contract.validate({
      tasks: [{ ...task, acceptanceCriteria: ['Metadata exists', ' Metadata exists '] }],
    }),
    /tasks\[0\]\.acceptanceCriteria\[1\].*acceptanceCriteria\[0\]/
  )
  assert.throws(
    () => contract.validate({ tasks: [task, task] }),
    /Duplicate task ID/
  )
  assert.throws(
    () =>
      contract.validate({ tasks: [{ ...task, requiredChecks: ['unknown'] }] }),
    /tasks\[0\]\.requiredChecks\[0\]/
  )
})

test('provider failures take precedence over a missing submission', () => {
  const collector = new AgentOutputCollector({ submission: draft })
  collector.append(
    Buffer.from(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: 'provider unavailable',
        },
      })
    )
  )
  assert.equal(collector.finish().failureReason, 'provider unavailable')
})

test('browser inspection submissions validate local case IDs before accepting a review', async (t) => {
  const target = { obligationId: 'layout', caseId: 'mobile' }
  const inspection = {
    ...target,
    status: 'disputed',
    reasoning: 'Viewport was 1280×720.',
  }
  const assessment = {
    result: review,
    inspectedObligationIds: ['layout'],
    limitations: ['Wrong viewport'],
    caseInspections: [inspection],
  }
  const result = await run(
    t,
    {
      kind: 'browser_evidence_review',
      context,
      ids: ['layout'],
      cases: [target],
    },
    [
      [
        {
          ...assessment,
          caseInspections: [{ ...inspection, caseId: 'unknown' }],
        },
      ],
      [{ ...assessment, caseInspections: [inspection, inspection] }],
      [assessment],
    ]
  )
  assert.match(result.errors[0], /Unknown browser case inspection.*unknown.*mobile/)
  assert.match(result.errors[1], /Duplicate browser case inspection.*mobile.*Valid pairs/)
  assert.equal(result.errors.length, 2)
  assert.deepEqual(result.output.submission?.value, assessment)
})

test('unstructured evidence requires an empty case list and rejects probe IDs', async t => {
  const value = { result: review, inspectedObligationIds: ['board'], limitations: [] }
  const accepted = { ...value, caseInspections: [] }
  const result = await run(t, {
    kind: 'browser_evidence_review', context, ids: ['board'], cases: [],
  }, [
    [value],
    [{ ...value, caseInspections: [
      { obligationId: 'board', caseId: 'probe-id', status: 'supported', reasoning: 'Visible board' },
    ] }],
    [accepted],
  ])
  assert.match(result.errors[0], /caseInspections.*required/)
  assert.match(result.errors[1], /Unknown browser case inspection.*probe-id.*caseInspections: \[\]/)
  assert.deepEqual(result.output.submission?.value, accepted)
})


test('one rejected browser review reports independent corrections and accepts one corrected retry', async t => {
  const valid = { result: review, inspectedObligationIds: ['layout'], caseInspections: [], limitations: [] }
  const invalid = {
    ...valid,
    inspectedObligationIds: ['old', 'layout', 'layout'],
    caseInspections: [{ obligationId: 'layout', caseId: 'old', status: 'supported', reasoning: 'Checked' }],
    result: {
      ...review,
      passed: false,
      reconciliation: [{ id: 'old', disposition: 'resolved', reason: 'Previously resolved', evidence: 'Inspected' }],
      repairGroups: [{ ids: ['unknown', 'also-unknown'], rationale: 'Related', constraints: 'Keep layout' }],
    },
  }
  const submission = { kind: 'browser_evidence_review' as const, ids: ['layout'], cases: [], context }
  const result = await run(t, submission, [[invalid], [valid]])
  assert.equal(result.errors.length, 1)
  const [feedback] = JSON.parse(result.errors[0])
  const { issues, remainingCorrections } = JSON.parse(feedback.text)
  assert.equal(remainingCorrections, 2)
  assert.deepEqual(issues.map((i: { path: string }) => i.path), [
    'inspectedObligationIds[0]', 'inspectedObligationIds[2]', 'caseInspections[0]',
    'result.passed', 'result.reconciliation', 'result.repairGroups[0].ids[0]', 'result.repairGroups[0].ids[1]',
  ])
  for (const issue of issues) {
    assert.ok(issue.code && issue.message && issue.expected && issue.correction)
    assert.ok(Object.hasOwn(issue, 'received'))
  }
  assert.equal(issues[3].received, false)
  assert.equal(issues[3].expected, 'true')
  assert.deepEqual(issues[4].received, ['old'])
  assert.equal(issues[4].expected, '[]')
  assert.match(issues[4].correction, /"reconciliation": \[\]/)
  assert.deepEqual(result.output.submission, { kind: submission.kind, value: valid })
})

test('schema errors leave independent browser inspection checks usable', async t => {
  const valid = { result: review, inspectedObligationIds: [], caseInspections: [], limitations: [] }
  const invalid = { ...valid, result: { ...review, summary: ' ', passed: 'yes' }, inspectedObligationIds: ['bad'] }
  const result = await run(t, { kind: 'browser_evidence_review', ids: [], cases: [], context }, [[invalid], [valid]])
  const [feedback] = JSON.parse(result.errors[0])
  const { issues } = JSON.parse(feedback.text)
  assert.deepEqual(issues.map((i: { path: string }) => i.path).sort(), ['inspectedObligationIds[0]', 'result.passed', 'result.summary'])
  assert.equal(issues.find((i: { code: string }) => i.code === 'pattern').expected, 'non-blank text')
  assert.deepEqual(result.output.submission?.value, valid)
})

test('source review collects independent coverage and reference issues', async t => {
  const result = await run(t, { kind: 'source_review', root: process.cwd(), ids: ['first', 'second'] }, [
    [{ results: [
      { obligationId: 'first', outcome: 'pass', explanation: 'Checked' },
      { obligationId: 'first', outcome: 'fail', explanation: 'Checked', references: [
        { path: '../outside', startLine: 1, endLine: 2 },
        { path: 'package.json', startLine: 2, endLine: 1 },
      ] },
    ] }],
    [{ results: ['first', 'second'].map(obligationId => ({ obligationId, outcome: 'inconclusive', explanation: 'No trace' })) }],
  ])
  const [feedback] = JSON.parse(result.errors[0])
  const { issues } = JSON.parse(feedback.text)
  assert.deepEqual(issues.map((i: { path: string }) => i.path), [
    'results[0].references', 'results[1].obligationId', 'results[1].references[0]', 'results[1].references[1]', 'results',
  ])
  assert.deepEqual(issues.at(-1).template.map((item: { obligationId: string }) => item.obligationId), ['second'])
  assert.equal(result.errors.length, 1)
  assert.ok(result.output.submission)
})

test('repeating a resolved browser finding returns a validated example and spends one attempt per call', async t => {
  const valid = { result: review, inspectedObligationIds: [], caseInspections: [], limitations: [] }
  const rejected = {
    ...valid,
    result: { ...review, reconciliation: [{ id: 'old', disposition: 'resolved', reason: 'Done', evidence: 'Checked' }] },
  }
  const reordered = Object.fromEntries(Object.entries(rejected).reverse())
  const resolved = {
    id: 'old', status: 'resolved' as const, originatingReviewId: 'r1', latestReviewId: 'r2',
    feedback: {
      id: 'old', severity: 'major' as const, category: 'layout', message: 'Alignment',
      failureScenario: 'Uncentered', requiredFix: 'Center', affectedPaths: ['style.css'], repairPaths: ['style.css'],
    },
  }
  const submission = { kind: 'browser_evidence_review' as const, ids: [], cases: [], context: { ...context, resolved: [resolved] } }
  const runResult = await run(t, submission, [[rejected], [reordered], [valid]])
  const [first, second] = runResult.errors.map(error => JSON.parse(JSON.parse(error)[0].text))
  assert.equal(first.repeat, undefined)
  assert.deepEqual(first.issues[0].example, [])
  assert.match(first.issues[0].message, /already resolved/)
  assert.equal(second.repeat.kind, 'identical_submission')
  assert.deepEqual(second.repeat.paths, ['result.reconciliation'])
  assert.equal(second.remainingCorrections, 1)
  assert.deepEqual(second.exampleSubmission, valid)
  assert.deepEqual(resolveSubmission(submission).validate(second.exampleSubmission), valid)
  assert.equal(rejected.result.reconciliation.length, 1)
  assert.deepEqual(runResult.output.submission?.value, valid)
})

test('changing unrelated text flags only unchanged rejected fields', async t => {
  const first = { ...review, passed: false, summary: 'Rejected' }
  const second = { ...first, summary: 'Still rejected' }
  const response = await run(t, { kind: 'review', context }, [[first], [second], [review]])
  const feedback = JSON.parse(JSON.parse(response.errors[1])[0].text)
  assert.equal(feedback.repeat.kind, 'unchanged_fields')
  assert.deepEqual(feedback.repeat.paths, ['passed'])
  assert.equal(feedback.exampleSubmission, undefined)
  assert.equal(feedback.issues[0].template, true)
})

test('a different rejected value at the same path is not a repeated submission', async t => {
  const response = await run(t, { kind: 'review', context }, [
    [{ ...review, summary: ' '.repeat(161) }],
    [{ ...review, summary: ' '.repeat(162) }],
    [review],
  ])
  const feedback = JSON.parse(JSON.parse(response.errors[1])[0].text)
  assert.equal(feedback.repeat, undefined)
  assert.equal(feedback.exampleSubmission, undefined)
})

test('missing assessments receive templates with current IDs and no invented evidence', async t => {
  const scope = {
    mode: 'revision' as const, ids: ['check'], requiredIds: ['check'], removedIds: [], openIds: ['f1'], resolvedIds: [],
  }
  const invalid = { summary: 'Review', approved: true, inspectedObligationIds: ['check'], findings: [], reconciliation: [] }
  const valid = { ...invalid, reconciliation: [{ id: 'f1', disposition: 'resolved', evidence: 'Inspected the changed assertion' }] }
  const response = await run(t, { kind: 'acceptance_plan_review', scope }, [[invalid], [invalid], [valid]])
  const feedback = JSON.parse(JSON.parse(response.errors[1])[0].text)
  assert.equal(feedback.issues[0].template[0].id, 'f1')
  assert.match(feedback.issues[0].template[0].evidence, /^<.*>$/)
  assert.equal(feedback.exampleSubmission, undefined)
  assert.deepEqual(response.output.submission?.value, valid)
})

test('large repeated reviews receive field examples without echoing the full submission', async t => {
  const invalid = {
    ...review, summary: 'x'.repeat(5000),
    reconciliation: [{ id: 'old', disposition: 'not_assessed', reason: 'Previously resolved' }],
  }
  const response = await run(t, { kind: 'review', context }, [[invalid], [invalid], [review]])
  const feedback = JSON.parse(JSON.parse(response.errors[1])[0].text)
  assert.equal(feedback.repeat.kind, 'identical_submission')
  assert.deepEqual(feedback.issues[0].example, [])
  assert.equal(feedback.exampleSubmission, undefined)
  assert.ok(!response.errors[1].includes(invalid.summary))
})
