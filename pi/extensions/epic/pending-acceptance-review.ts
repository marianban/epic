import { arr, compile, int, obj } from '@earendil-works/pi-schema'
import { acceptanceReviewSchema } from './acceptance-review-submission.ts'
import { text } from './submission-contract.ts'
import { verificationPlanSchema } from './verification-contract.ts'
import { validateVerificationPlan } from './verification-plan.ts'
import type { TaskVerificationRecord } from './verification-types.ts'

const pending = compile(
  obj({
    revision: int({ minimum: 2, maximum: Number.MAX_SAFE_INTEGER }),
    previous: obj({
      plan: verificationPlanSchema,
      review: acceptanceReviewSchema,
    }),
    resolved: arr(
      obj({ id: text, problem: text, obligationId: text, resolution: text })
    ),
  })
)

export function validatePendingReview(record: TaskVerificationRecord): void {
  const history = record.pendingReview
  if (record.plan || !pending.check(history))
    throw new Error('Invalid pending acceptance review.')
  const {
    previous: { plan, review },
    revision,
    resolved,
  } = history
  validateVerificationPlan(plan, record.criteria, record.criterionVersion)
  if (
    plan.version !== record.plans.length + 1 ||
    review.approved ||
    !review.findings.length
  )
    throw new Error(
      'Expected a rejected candidate for the next acceptance plan.'
    )
  const ids = new Set<string>()
  for (const { id } of [...review.findings, ...resolved]) {
    const match = /^F([1-9]\d*)\.[1-9]\d*$/.exec(id)
    if (!match || Number(match[1]) >= revision || ids.has(id))
      throw new Error('Invalid pending acceptance finding ID: ' + id)
    ids.add(id)
  }
  for (const { obligationId } of review.findings) {
    if (
      !plan.obligations.some((o) => o.id === obligationId) ||
      !review.inspectedObligationIds.includes(obligationId)
    )
      throw new Error(
        'Invalid pending acceptance finding target: ' + obligationId
      )
  }
}
