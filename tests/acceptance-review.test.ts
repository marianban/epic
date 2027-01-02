import { executionInstructions } from '../pi/extensions/epic/verification-runtime.ts'
import { reviewAcceptancePlan } from '../pi/extensions/epic/acceptance-plan-review.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  nextReviewHistory,
  reviewScope,
  type ReviewHistory,
} from '../pi/extensions/epic/acceptance-review-scope.ts'
import {
  acceptanceReviewContract,
  type AcceptanceReview,
} from '../pi/extensions/epic/acceptance-review-submission.ts'
import type { VerificationPlan } from '../pi/extensions/epic/verification-types.ts'

function plan(ids: string[]): VerificationPlan {
  return {
    version: 1,
    criterionVersion: 1,
    criteria: ['A', 'B', 'C'].map((id) => ({ id, text: 'Show ' + id })),
    obligations: ids.map((id) => ({
      id,
      criterionId: id[0],
      expected: 'Show ' + id,
      method: 'agent_browser',
    })),
  }
}

const finding = {
  id: 'F1.1',
  obligationId: 'A1',
  problem: 'Wrong target.',
  evidence: 'The selector targets the footer.',
  requiredFix: 'Inspect the host.',
}
const initial: AcceptanceReview = {
  approved: false,
  summary: 'Wrong target.',
  reconciliation: [],
  inspectedObligationIds: ['A1', 'A2', 'B1', 'B2', 'C1'],
  findings: [finding],
}
const previous = { plan: plan(initial.inspectedObligationIds), review: initial }
const corrected: AcceptanceReview = {
  approved: true,
  summary: 'The host is checked.',
  inspectedObligationIds: ['A1'],
  findings: [],
  reconciliation: [
    {
      id: 'F1.1',
      disposition: 'resolved',
      evidence: 'The selector now targets the host.',
    },
  ],
}

test('review challenges a step-free parent-relative check against viewport centering', async () => {
  const candidate = structuredClone(previous.plan)
  candidate.criteria[0].text = 'Center the canvas in the viewport.'
  candidate.obligations[0].expected =
    'After the game loads, compare the rendered canvas center with its parent.\nRecord both centers.'
  const task = {
    id: 'T', title: 'Layout', objective: candidate.criteria[0].text, reason: 'Visible output',
    files: { context: [], expectedChanges: [] }, implementation: [],
    acceptanceCriteria: candidate.criteria.map(c => c.text),
    verification: [], manualReviewSteps: [], risks: [], requiredChecks: [], deferredChecks: [],
  }
  const { review } = await reviewAcceptancePlan(
    task, candidate, { revision: 1, previous: undefined, resolved: [] },
    'review', async (prompt) => {
      assert.ok(prompt.includes(executionInstructions))
      assert.ok(prompt.includes(JSON.stringify(candidate)))
      assert.match(prompt, /Do not prescribe fields/)
      assert.match(prompt, /Never require a second specification/)
      assert.match(prompt, /Do not ask the planner to invent tolerances/)
      assert.match(prompt, /leave probe details to the verifier/)
      assert.match(prompt, /only when it prevents a reliable judgment/)
      assert.match(prompt, /observable target.*inputs.*readiness.*measurement conditions.*pass rule.*evidence/)
      assert.match(prompt, /broken implementation.*shifted parent.*backing width/)
      assert.match(prompt, /installation receipt.*command evidence/)
      assert.match(prompt, /human_only decision/)
      assert.match(prompt, /failing operation.*smallest sufficient correction/)
      assert.doesNotMatch(prompt, /validate_verification_checks|validate_shell_command|submit_acceptance_plan\b/)
      return {
        role: 'verification-plan-reviewer', exitCode: 0, output: '', stderr: '', stdoutLogPath: 'review',
        submission: { kind: 'acceptance_plan_review', value: {
          ...initial, findings: [{
            ...finding, id: 'new:1',
            evidence: 'A shifted parent could pass while the canvas is off center.',
            requiredFix: 'Compare rendered bounds with the actual viewport center.',
          }],
        } },
      }
    }
  )
  assert.equal(review.approved, false)
  assert.match(review.findings[0].evidence, /shifted parent/)
})

test('revision scope covers open, changed, added and removed checks while preserving unaffected siblings', () => {
  const next = plan(['C1', 'B2', 'A1', 'A2', 'C2'])
  next.obligations[3].expected = 'Show the updated host'
  const scope = reviewScope(next, previous, [])
  assert.deepEqual(scope, {
    mode: 'revision',
    ids: ['C1', 'B2', 'A1', 'A2', 'C2'],
    requiredIds: ['B2', 'A1', 'A2', 'C2'],
    removedIds: ['B1'],
    openIds: ['F1.1'],
    resolvedIds: [],
  })
  const contract = acceptanceReviewContract(scope)
  assert.throws(() => contract.validate(corrected), /required obligations/)
  contract.validate({
    ...corrected,
    inspectedObligationIds: ['B2', 'A1', 'A2', 'C2'],
  })
})

test('reconciliation rejects dropped, contradictory, duplicate or invented findings', () => {
  const contract = acceptanceReviewContract(
    reviewScope(previous.plan, previous, [])
  )
  contract.validate(corrected)
  const open = { ...corrected.reconciliation[0], disposition: 'open' }
  for (const reconciliation of [
    [],
    [open],
    [open, open],
    [{ ...open, id: 'unknown' }],
  ]) {
    assert.throws(
      () => contract.validate({ ...corrected, reconciliation }),
      /reconciliation/
    )
  }
  const rejected = { ...corrected, approved: false, findings: [finding] }
  assert.throws(() => contract.validate(rejected), /reconciliation/)
  contract.validate({ ...rejected, reconciliation: [open] })
  assert.throws(
    () =>
      contract.validate({
        ...rejected,
        reconciliation: [open],
        findings: [finding, finding],
      }),
    /unique finding/
  )
  assert.throws(
    () =>
      contract.validate({
        ...rejected,
        findings: [{ ...finding, id: 'F9.9', justification: 'New evidence' }],
      }),
    /known finding/
  )
})

test('new and recurring blockers require justification and resolved IDs survive later revisions', () => {
  const history: ReviewHistory = { revision: 2, previous, resolved: [] }
  const second = acceptanceReviewContract(
    reviewScope(previous.plan, previous, [])
  )
  const missed = {
    ...finding,
    obligationId: 'C1',
    id: 'new:1',
    problem: 'Missing visibility assertion.',
  }
  const update = {
    ...corrected,
    approved: false,
    inspectedObligationIds: ['A1', 'C1'],
    findings: [missed],
  }
  assert.throws(() => second.validate(update), /justification/)
  const justified = {
    ...missed,
    justification: 'The revised shared fixture allows hidden targets.',
  }
  assert.throws(
    () =>
      second.validate({
        ...update,
        inspectedObligationIds: ['A1'],
        findings: [justified],
      }),
    /inspected current obligation/
  )
  second.validate({ ...update, findings: [justified] })
  const candidate = {
    plan: previous.plan,
    review: { ...update, findings: [{ ...justified, id: 'F2.1' }] },
  }
  const next = nextReviewHistory(history, candidate)
  assert.equal(next.resolved[0].id, finding.id)
  const third = acceptanceReviewContract(
    reviewScope(
      previous.plan,
      candidate,
      next.resolved.map((f) => f.id)
    )
  )
  const recurrence = {
    ...update,
    reconciliation: [{ ...corrected.reconciliation[0], id: 'F2.1' }],
    findings: [finding],
  }
  assert.throws(() => third.validate(recurrence), /justification/)
  const review = third.validate({
    ...recurrence,
    findings: [
      { ...finding, justification: 'The shared selector was reverted.' },
    ],
  })
  const final = nextReviewHistory(next, { plan: previous.plan, review })
  assert.deepEqual(
    final.resolved.map((f) => f.id),
    ['F2.1']
  )
  assert.equal(final.previous?.review.findings[0].id, 'F1.1')
})

test('revision scope includes a change confined to a structured case input', () => {
  const prior = structuredClone(previous)
  prior.plan.obligations[1].specification = {
    target: 'Main panel',
    setup: 'Wait for content',
    cases: [{ id: 'mobile', input: 'Resize to 375×667' }],
    procedure: ['Read rendered width'],
    evidence: ['width'],
  }
  const next = structuredClone(prior.plan)
  const spec = next.obligations[1].specification
  assert.ok(spec)
  spec.cases[0].input = 'Resize to 390×844'
  const scope = reviewScope(next, prior, [])
  assert.equal(scope.mode, 'revision')
  assert.deepEqual(scope.requiredIds, ['A1', 'A2'])
})
