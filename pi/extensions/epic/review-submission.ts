import { arr, bool, int, obj, oneOf, opt } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { validateReconciliation } from './finding-reconciliation.ts'
import type { FindingReviewContext } from './verification-types.ts'
import { validateBrowserInspection } from './browser-evidence-review.ts'

const reviewSchema = obj({
  passed: bool(),
  summary: text,
  acceptanceCriteria: arr(
    obj({
      criterion: text,
      status: oneOf([
        'met',
        'partially_met',
        'not_met',
        'manual_review_pending',
      ]),
      evidence: text,
    })
  ),
  reconciliation: arr(
    obj({
      id: text,
      disposition: oneOf(['open', 'resolved', 'superseded', 'not_assessed']),
      reason: text,
      evidence: opt(text),
      canonicalId: opt(text),
    })
  ),
  findings: arr(
    obj({
      id: text,
      severity: oneOf(['blocker', 'major', 'minor', 'suggestion']),
      category: text,
      file: opt(text),
      lineStart: opt(int()),
      lineEnd: opt(int()),
      symbol: opt(text),
      message: text,
      failureScenario: text,
      requiredFix: text,
      affectedPaths: arr(text),
      repairPaths: arr(text),
    })
  ),
})
export function reviewContract(context: FindingReviewContext) {
  return contract({
    toolName: 'submit_review',
    description: 'Submit the semantic review and reconcile all open findings.',
    schema: reviewSchema,
    maxSubmissions: 3,
    constrainedSampling: false,
    validate(value) {
      validateReconciliation(context.findings, context, value, true)
    },
  })
}
export function evidenceContract(context: FindingReviewContext, ids: string[]) {
  return contract({
    toolName: 'submit_browser_evidence_review',
    description:
      'Submit the browser evidence review, inspected obligations and limitations. Report incomplete inspections honestly.',
    schema: obj({
      result: reviewSchema,
      inspectedObligationIds: arr(text),
      limitations: arr(text),
    }),
    maxSubmissions: 3,
    constrainedSampling: false,
    validate(value) {
      validateBrowserInspection(value, ids)
      validateReconciliation(context.findings, context, value.result, true)
    },
  })
}
