import { arr, bool, int, obj, oneOf, opt } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { validateReconciliation } from './finding-reconciliation.ts'
import type { FindingReviewContext } from './verification-types.ts'
import { validateBrowserInspection, type InspectionTarget } from './browser-evidence-review.ts'
import { PlanValidationError } from './plan-validation-error.ts'

const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const reviewSchema = obj({
  repairGroups: opt(arr(obj({
    ids: arr(text, { minItems: 2, uniqueItems: true }),
    rationale: text,
    constraints: text,
  }))),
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
      reopenEvidence: opt(text),
      severity: oneOf(['blocker', 'major', 'minor', 'suggestion']),
      category: text,
      file: opt(text),
      lineStart: opt(line),
      lineEnd: opt(line),
      symbol: opt(text),
      message: text,
      failureScenario: text,
      requiredFix: text,
      affectedPaths: arr(text),
      repairPaths: arr(text),
    })
  ),
})
function validateRanges(
  findings: { lineStart?: number; lineEnd?: number }[],
  path: string
) {
  const issues = findings.flatMap(({ lineStart, lineEnd }, index) =>
    lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart
      ? [{
          path: `${path}[${index}].lineEnd`,
          code: 'invalid_range',
          message: 'lineEnd must be greater than or equal to lineStart.',
        }]
      : []
  )
  if (issues.length) throw new PlanValidationError(issues)
}

export function reviewContract(context: FindingReviewContext) {
  return contract({
    toolName: 'submit_review',
    description: 'Submit the semantic review and reconcile all open findings.',
    schema: reviewSchema,
    maxSubmissions: 3,
    constrainedSampling: false,
    validate(value) {
      validateRanges(value.findings, 'findings')
      validateReconciliation([...context.findings, ...(context.resolved ?? [])], context, value, true)
    },
  })
}
export function evidenceContract(context: FindingReviewContext, ids: string[], cases: InspectionTarget[]) {
  return contract({
    toolName: 'submit_browser_evidence_review',
    description:
      'Submit the browser evidence review, inspected obligations and limitations. Report incomplete inspections honestly.',
    schema: obj({
      result: reviewSchema,
      inspectedObligationIds: arr(text),
      caseInspections: arr(obj({
        obligationId: text, caseId: text, status: oneOf(['supported', 'disputed']), reasoning: text,
      })),
      limitations: arr(text),
    }),
    maxSubmissions: 3,
    constrainedSampling: false,
    validate(value) {
      validateRanges(value.result.findings, 'result.findings')
      validateBrowserInspection(value, ids, cases)
      validateReconciliation([...context.findings, ...(context.resolved ?? [])], context, value.result, true)
    },
  })
}
