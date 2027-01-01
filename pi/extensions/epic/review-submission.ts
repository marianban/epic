import {
  arr,
  compile,
  bool,
  int,
  obj,
  oneOf,
  opt,
} from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { validateReconciliation } from './finding-reconciliation.ts'
import type { FindingReviewContext } from './verification-types.ts'
import {
  inspectionIssues,
  type InspectionTarget,
} from './browser-evidence-review.ts'
import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'

const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const reviewSchema = obj({
  repairGroups: opt(
    arr(
      obj({
        ids: arr(text, { minItems: 2, uniqueItems: true }),
        rationale: text,
        constraints: text,
      })
    )
  ),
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
function rangeIssues(
  findings: { lineStart?: number; lineEnd?: number }[],
  path: string
) {
  return findings.flatMap(({ lineStart, lineEnd }, index) =>
    lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart
      ? [
          {
            path: `${path}[${index}].lineEnd`,
            code: 'invalid_range',
            template: lineStart,
            expected: `at least ${lineStart}`,
            correction: 'Increase lineEnd or correct lineStart.',
            message: 'lineEnd must be greater than or equal to lineStart.',
          },
        ]
      : []
  )
}

function reviewIssues(
  context: FindingReviewContext,
  value: unknown,
  prefix: string
): PlanValidationIssue[] {
  try {
    validateReconciliation(
      [...context.findings, ...(context.resolved ?? [])],
      context,
      value,
      true
    )
    return []
  } catch (error) {
    if (!(error instanceof PlanValidationError)) throw error
    return error.issues.map((issue) => ({
      ...issue,
      path: prefix + issue.path,
    }))
  }
}

export function reviewContract(context: FindingReviewContext) {
  return contract({
    toolName: 'submit_review',
    description: 'Submit the semantic review and reconcile all open findings.',
    schema: reviewSchema,
    maxSubmissions: 3,
    constrainedSampling: false,
    validate(value) {
      const issues = [
        ...rangeIssues(value.findings, 'findings'),
        ...reviewIssues(context, value, ''),
      ]
      if (issues.length) throw new PlanValidationError(issues)
    },
  })
}
const inspectionFields = {
  inspectedObligationIds: arr(text),
  caseInspections: arr(
    obj({
      obligationId: text,
      caseId: text,
      status: oneOf(['supported', 'disputed']),
      reasoning: text,
    })
  ),
}
const inspectionValidator = compile(obj(inspectionFields))
const reviewValidator = compile(reviewSchema)

export function evidenceContract(
  context: FindingReviewContext,
  ids: string[],
  cases: InspectionTarget[]
) {
  return contract({
    toolName: 'submit_browser_evidence_review',
    description:
      'Submit the browser evidence review, inspected obligations and limitations. Report incomplete inspections honestly.',
    schema: obj({
      result: reviewSchema,
      ...inspectionFields,
      limitations: arr(text),
    }),
    maxSubmissions: 3,
    constrainedSampling: false,
    independentIssues(value) {
      if (!value || typeof value !== 'object') return []
      const { result, inspectedObligationIds, caseInspections } =
        value as Record<string, unknown>
      const inspection = { inspectedObligationIds, caseInspections }
      const issues: PlanValidationIssue[] = []
      if (reviewValidator.check(result))
        issues.push(
          ...rangeIssues(result.findings, 'result.findings'),
          ...reviewIssues(context, result, 'result.')
        )
      if (inspectionValidator.check(inspection))
        issues.push(...inspectionIssues(inspection, ids, cases))
      return issues
    },
    validate(value) {
      const issues = [
        ...rangeIssues(value.result.findings, 'result.findings'),
        ...inspectionIssues(value, ids, cases),
        ...reviewIssues(context, value.result, 'result.'),
      ]
      if (issues.length) throw new PlanValidationError(issues)
    },
  })
}
