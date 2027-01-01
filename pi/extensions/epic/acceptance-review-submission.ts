import { reconciliationExample } from './submission-examples.ts'
import {
  arr,
  bool,
  obj,
  oneOf,
  opt,
  type Static,
} from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
import type { ReviewScope } from './acceptance-review-scope.ts'

export const acceptanceReviewSchema = obj({
  approved: bool(),
  summary: text,
  inspectedObligationIds: arr(text),
  reconciliation: arr(
    obj({
      id: text,
      disposition: oneOf(['open', 'resolved']),
      evidence: text,
    })
  ),
  findings: arr(
    obj({
      id: text,
      obligationId: text,
      problem: text,
      evidence: text,
      requiredFix: text,
      justification: opt(text),
    })
  ),
})

export type AcceptanceReview = Static<typeof acceptanceReviewSchema>

function coversExactly(ids: string[], required: string[]) {
  const actual = new Set(ids)
  return (
    ids.length === required.length &&
    actual.size === ids.length &&
    required.every((id) => actual.has(id))
  )
}

function validateReview(scope: ReviewScope, review: AcceptanceReview) {
  const { approved, inspectedObligationIds, findings, reconciliation } = review
  const issues: PlanValidationIssue[] = []
  const inspected = new Set(inspectedObligationIds)
  const required = scope.mode === 'initial' ? scope.ids : scope.requiredIds
  if (
    inspected.size !== inspectedObligationIds.length ||
    inspectedObligationIds.some((id) => !scope.ids.includes(id)) ||
    required.some((id) => !inspected.has(id))
  )
    issues.push({
      path: 'inspectedObligationIds',
      received: inspectedObligationIds,
      template: [...new Set([...required, ...inspectedObligationIds.filter(id => scope.ids.includes(id))])],
      expected: JSON.stringify({ required, allowed: scope.ids }),
      correction: 'List each required ID once and remove unknown or duplicate IDs.',
      code: 'coverage',
      message:
        'List all required obligations and any other inspected current obligations exactly once.',
    })

  const open = scope.mode === 'initial' ? [] : scope.openIds
  if (
    !coversExactly(
      reconciliation.map((d) => d.id),
      open
    )
  )
    issues.push({
      path: 'reconciliation',
      received: reconciliation.map(d => d.id),
      expected: JSON.stringify(open),
      ...reconciliationExample(open, reconciliation, id => ({
        id, disposition: '<open or resolved after assessment>',
        evidence: '<cite the current verification evidence>',
      })),
      correction: open.length ? 'Reconcile exactly the listed open IDs.' : 'Submit "reconciliation": [].',
      code: 'coverage',
      message:
        'Reconcile every prior open finding exactly once and no other IDs.',
    })
  const ids = new Set(findings.map((f) => f.id))
  if (ids.size !== findings.length)
    issues.push({
      path: 'findings',
      code: 'duplicate',
      message: 'Use unique finding IDs.',
    })
  for (const d of reconciliation)
    if ((d.disposition === 'open') !== ids.has(d.id))
      issues.push({
        path: 'reconciliation',
        code: 'disposition',
        message:
          'Include updated feedback only for findings that remain open: ' +
          d.id,
      })

  for (const [index, finding] of findings.entries()) {
    const path = 'findings[' + index + ']'
    if (!inspected.has(finding.obligationId))
      issues.push({
        path: path + '.obligationId',
        code: 'unknown_obligation',
        message: 'Identify an inspected current obligation.',
      })
    if (open.includes(finding.id)) continue
    const reopened =
      scope.mode === 'revision' && scope.resolvedIds.includes(finding.id)
    if (!reopened && !/^new:[1-9]\d*$/.test(finding.id))
      issues.push({
        path: path + '.id',
        code: 'unknown_finding',
        message: 'Use a known finding ID or a fresh new:N ID.',
      })
    if (scope.mode === 'revision' && !finding.justification?.trim())
      issues.push({
        path: path + '.justification',
        code: 'justification',
        message:
          'Justify each new or reopened blocker with the regression or newly identified material evidence.',
      })
  }
  if (approved !== (findings.length === 0))
    issues.push({
      path: 'approved',
      template: !findings.length,
      code: 'verdict', expected: String(!findings.length), correction: 'Match approved to the blocker count.',
      message: 'Approve exactly when there are no blocking findings.',
    })
  if (issues.length) throw new PlanValidationError(issues)
}

export function acceptanceReviewContract(scope: ReviewScope) {
  return contract({
    toolName: 'submit_acceptance_plan_review',
    description:
      'Report inspected obligations, reconcile prior blockers and submit current material defects.',
    schema: acceptanceReviewSchema,
    maxSubmissions: 3,
    constrainedSampling: false,
    validate: (review) => validateReview(scope, review),
  })
}
