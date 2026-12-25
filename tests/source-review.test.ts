import { reviewScope } from '../pi/extensions/epic/acceptance-review-scope.ts'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  resolveSubmission,
  checkSubmissionRole,
} from '../pi/extensions/epic/submission-invocation.ts'
import { submissionCollector } from '../pi/extensions/epic/submission-collector.ts'
import { validateSubmittedPlan } from '../pi/extensions/epic/verification-plan.ts'

const criteria = [
  { id: 'AC', text: 'Initial coordinates depend on the scene.' },
]
const obligation = {
  id: 'one',
  criterionId: 'AC',
  expected: 'Position derives from width.',
  method: 'source_review',
  question: 'Trace width to initial x.',
  pathHints: ['future.js'],
}
function validate(fields: object) {
  return validateSubmittedPlan(
    { criteria, criterionVersion: 2, version: 4, obligations: [fields] },
    criteria,
    2,
    4
  )
}

test('source questions and typed checks are mutually exclusive', () => {
  validate(obligation)
  for (const [key, value] of Object.entries({
    question: ' ',
    pathHints: ['../x'],
    command: 'true',
    commandProtocol: 'verdict-v1',
    reason: 'manual',
    execution: { kind: 'node', source: 'return 0' },
    steps: [{ action: 'inspect', expression: 'true' }],
    paths: ['src'],
    changeCheck: 'scope',
  }))
    assert.throws(
      () => validate({ ...obligation, [key]: value }),
      new RegExp('obligations\\[0\\]\\.' + key)
    )
  const automated = {
    id: 'one',
    criterionId: 'AC',
    expected: 'Present',
    method: 'automated',
  }
  const execution = { kind: 'node', source: 'return 0' }
  assert.throws(
    () =>
      validate({
        ...automated,
        execution,
        steps: [{ action: 'inspect', expression: 'true' }],
      }),
    /execution/
  )
  assert.throws(
    () =>
      validate({ ...automated, execution: { ...execution, command: 'echo' } }),
    /execution.command/
  )
  assert.throws(
    () =>
      validate({
        ...automated,
        execution: { ...execution, source: 'await execFile("git",["status"])' },
      }),
    /project_changes/
  )
})

test('tool and collector require exact IDs and fresh, accessible line references', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'source-review-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const submission = {
    kind: 'source_review' as const,
    root,
    ids: ['one', 'two'],
  }
  checkSubmissionRole('reviewer', submission)
  assert.throws(() => checkSubmissionRole('implementer', submission))
  const contract = resolveSubmission(submission)
  const ref = { path: 'a.js', startLine: 1, endLine: 1 }
  await writeFile(join(root, 'a.js'), 'const x=480\n')
  await symlink('/etc/passwd', join(root, 'external'))
  await writeFile(join(root, '.env'), 'private')
  await symlink('.env', join(root, 'alias'))
  const one = {
    obligationId: 'one',
    outcome: 'fail',
    explanation: 'x is fixed at 480.',
    references: [ref],
  }
  const two = {
    obligationId: 'two',
    outcome: 'inconclusive',
    explanation: 'The external scene is unavailable.',
  }
  for (const results of [
    [one],
    [one, one],
    [one, two, one],
    [one, { ...two, obligationId: 'x' }],
    [{ ...one, references: [] }, two],
  ])
    assert.throws(() => contract.validate({ results }))
  for (const bad of [
    { path: 'external' },
    { path: 'alias' },
    { path: '../other' },
    { path: 'missing' },
    { startLine: 0 },
    { endLine: 2 },
    { startLine: 2, endLine: 1 },
  ]) {
    assert.throws(() =>
      contract.validate({
        results: [{ ...one, references: [{ ...ref, ...bad }] }, two],
      })
    )
  }
  const collector = submissionCollector({ submission }, undefined)
  assert.ok(collector)
  const args = { results: [one, two] }
  const event = { toolName: contract.toolName, toolCallId: 'x', args }
  collector.observe({ ...event, type: 'tool_execution_start' })
  const details = contract.acknowledgement(contract.validate(args))
  await writeFile(join(root, 'a.js'), 'const x=width/2')
  assert.throws(
    () =>
      collector.observe({
        ...event,
        type: 'tool_execution_end',
        isError: false,
        result: { details },
      }),
    /acknowledgement/
  )
})

test('revision scope preserves IDs and rechecks changed questions and measurements', () => {
  const plan = validate(obligation)
  plan.obligations.push({
    id: 'two',
    criterionId: 'AC',
    expected: 'Width exists.',
    method: 'static',
    execution: {
      kind: 'node',
      source: 'return {passed:true,observation:"width"}',
    },
  })
  const next = structuredClone(plan)
  next.obligations[0].question = 'Follow the new helper to both placements.'
  next.obligations[1].execution = {
    kind: 'node',
    source: 'return {passed:false,observation:"missing"}',
  }
  const scope = reviewScope(
    next,
    {
      plan,
      review: {
        approved: false,
        findings: [],
        summary: 'Review.',
        inspectedObligationIds: ['one', 'two'],
        reconciliation: [],
      },
    },
    ['F1.1']
  )
  assert.ok(scope.mode === 'revision')
  assert.deepEqual(scope.requiredIds, ['one', 'two'])
  assert.deepEqual(scope.resolvedIds, ['F1.1'])
})
