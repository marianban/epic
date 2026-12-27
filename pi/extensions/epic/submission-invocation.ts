import type { InspectionTarget } from './browser-evidence-review.ts'
import { sourceReviewContract } from './source-review-submission.ts'
import type { ReviewScope } from './acceptance-review-scope.ts'
import { acceptanceReviewContract } from './acceptance-review-submission.ts'
import { planContract, type PlanContext } from './plan-submission.ts'
import { scoutContract } from './scout-submission.ts'
import {
  taskPlanContract,
  type TaskPlanContext,
} from './task-plan-submission.ts'
import { reviewContract, evidenceContract } from './review-submission.ts'
import type { FindingReviewContext } from './verification-types.ts'
import type { SubmissionContract } from './submission-session.ts'
export type SubmissionContext =
  | { kind: 'scout_report' }
  | ({ kind: 'plan' } & PlanContext)
  | ({ kind: 'task_plan' } & TaskPlanContext)
  | { kind: 'acceptance_plan_review'; scope: ReviewScope }
  | { kind: 'source_review'; root: string; ids: string[] }
  | { kind: 'review'; context: FindingReviewContext }
  | {
      kind: 'browser_evidence_review'
      cases: InspectionTarget[]
      context: FindingReviewContext
      ids: string[]
    }

export function resolveSubmission(
  input: SubmissionContext
): SubmissionContract<unknown> {
  switch (input.kind) {
    case 'plan':
      return planContract(input)
    case 'scout_report':
      return scoutContract
    case 'task_plan':
      return taskPlanContract(input)
    case 'acceptance_plan_review':
      return acceptanceReviewContract(input.scope)
    case 'source_review':
      return sourceReviewContract(input.root, input.ids)
    case 'review':
      return reviewContract(input.context)
    case 'browser_evidence_review':
      return evidenceContract(input.context, input.ids, input.cases)
    default:
      throw new Error('Unknown submission kind.')
  }
}
export function checkSubmissionRole(
  role: string,
  submission: SubmissionContext | undefined
) {
  const expected: Record<string, string[]> = {
    scout: ['scout_report'],
    planner: ['plan'],
    'plan-reviewer': ['plan'],
    'task-planner': ['task_plan'],
    'verification-plan-reviewer': ['acceptance_plan_review'],
    reviewer: ['review', 'source_review', 'browser_evidence_review'],
  }
  if (
    submission?.kind === 'plan' &&
    (role === 'plan-reviewer') !== (submission.mode === 'revision')
  )
    throw new Error('Invalid plan mode for ' + role)
  if (submission ? !expected[role]?.includes(submission.kind) : expected[role])
    throw new Error('Invalid submission context for ' + role)
}
export interface Submitted {
  kind: SubmissionContext['kind']
  value: unknown
}
export function submitted(
  run: { submission?: Submitted },
  kind: Submitted['kind']
) {
  if (run.submission?.kind !== kind)
    throw new Error('Expected a successful submit_' + kind + ' call.')
  return run.submission.value
}
