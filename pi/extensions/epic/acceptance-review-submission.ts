import { arr, bool, obj } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { PlanValidationError } from './plan-validation-error.ts'

export function acceptanceReviewContract(ids: string[]) {
  return contract({
    toolName: 'submit_acceptance_plan_review',
    description:
      'Report every inspected obligation and any blocking defects in the verification plan.',
    schema: obj({
      approved: bool(),
      summary: text,
      inspectedObligationIds: arr(text),
      findings: arr(
        obj({
          obligationId: text,
          problem: text,
          evidence: text,
          requiredFix: text,
        })
      ),
    }),
    maxSubmissions: 3,
    constrainedSampling: false,
    validate({ approved, inspectedObligationIds, findings }) {
      const issues = []
      const inspected = new Set(inspectedObligationIds)
      if (
        inspectedObligationIds.length !== ids.length ||
        ids.some((id) => !inspected.has(id))
      )
        issues.push({
          path: 'inspectedObligationIds',
          code: 'coverage',
          message: 'Inspect and list every plan obligation exactly once.',
        })
      for (const [index, finding] of findings.entries())
        if (!ids.includes(finding.obligationId))
          issues.push({
            path: `findings[${index}].obligationId`,
            code: 'unknown_obligation',
            message: 'Identify an obligation in this plan.',
          })
      if (approved !== (findings.length === 0))
        issues.push({
          path: 'approved',
          code: 'verdict',
          message: 'Approve exactly when there are no blocking findings.',
        })
      if (issues.length) throw new PlanValidationError(issues)
    },
  })
}
