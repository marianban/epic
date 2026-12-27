import { assertCurrentSourceEvidence } from './source-artifact.ts'
import { dirname } from 'node:path'
import { reviewFailures, failureRepairFeedback, canRepairReviewedTask } from './failure-review.ts'
import { hasPendingFinalVerification } from './final-verification-status.ts'
import {
  assertManualReviewTask,
  currentManualReview,
  humanRepairFeedback,
} from './manual-review.ts'
import type { EpicDomainState, EpicClock } from './types.ts'
import { assertTaskRepairAvailable, canApproveTask, reviewPhase } from './task-review-policy.ts'
import type {
  TaskDecisionRequest,
  HumanReviewReport,
} from './verification-types.ts'
import {
  VerificationStore,
  taskVerificationPath,
} from './verification-store.ts'

export async function decideTask(
  state: EpicDomainState,
  request: TaskDecisionRequest,
  clock: EpicClock
): Promise<EpicDomainState> {
  if (
    ![
      'approve',
      'grant',
      'verify',
      'revise_criteria',
      'update_manual_review',
      'review_failure',
      'complete_failure_review',
    ].includes(request.kind)
  )
    throw new Error(`Unsupported task decision: ${request.kind}`)
  const store = new VerificationStore(taskVerificationPath(state), clock)
  const record = await store.read()
  const report = record.report
  if (!report) throw new Error('No human-review report is available.')
  const identity = report.identity
  if (
    request.kind !== 'approve' &&
    (request.identity !== identity ||
      request.reportId !== report.id ||
      !request.reason.trim())
  )
    throw new Error(
      'Decision requires the current attempt/report and an explicit reason.'
    )
  const manualReview = currentManualReview(record)
  assertManualReviewTask(state, manualReview)
  if (request.kind === 'complete_failure_review') {
    if (reviewPhase(record) !== 'resolved' || hasPendingFinalVerification(record))
      throw new Error('Resolve all findings and finish verification before starting manual review.')
    manualReview.failureReviewCompletedAt = clock.nowMs()
    await store.write(record)
    return { ...state, failureReason: undefined }
  }
  if (request.kind === 'review_failure') {
    if (manualReview.failureReviewCompletedAt !== undefined)
      throw new Error('Failure review is already complete for this report.')
    if (!reviewFailures(record).some(f => f.id === request.failureId) ||
        !['request_fix', 'false_positive', 'accepted_noncritical', 'not_checked'].includes(request.disposition))
      throw new Error('Failure decision requires a finding from the current report and a valid disposition.')
    if (request.disposition === 'not_checked') {
      record.decisions = record.decisions.filter(decision =>
        decision.identity !== identity || decision.reportId !== report.id ||
        !['request_fix', 'false_positive', 'accepted_noncritical'].includes(decision.kind) ||
        !decision.obligations.includes(request.failureId))
    } else {
      record.decisions.push({ kind: request.disposition, identity, reportId: report.id,
        obligations: [request.failureId], reason: request.reason, at: clock.nowMs() })
    }
    await store.write(record)
    return { ...state, failureReason: undefined }
  }
  if (request.kind === 'update_manual_review') {
    if (reviewPhase(record) !== 'manual')
      throw new Error('Complete failure review before editing manual review steps.')
    const item = manualReview.items.find((i) => i.id === request.itemId)
    if (
      !item ||
      !['not_checked', 'passed', 'failed'].includes(request.status) ||
      typeof request.observation !== 'string' ||
      (request.status === 'failed' && !request.observation.trim())
    )
      throw new Error(
        'Manual review update requires a valid item, status, and an observation for failures.'
      )
    item.status = request.status
    item.observation = request.observation
    item.updatedAt = clock.nowMs()
    await store.write(record)
    return { ...state, failureReason: undefined }
  }
  if (request.kind === 'approve' && hasPendingFinalVerification(record))
    throw new Error('Ordinary approval is unavailable: required final verification is pending. Choose Continue to finish verification.')
  if (
    request.kind === 'approve' &&
    !canApproveTask(record)
  )
    throw new Error(
      `Ordinary approval is unavailable: ${report.readiness}. Complete the review checklist and resolve actionable failures and likely failures.`
    )
  if (request.kind === 'verify') {
    if (!hasPendingFinalVerification(record) && record.schedule.phase === 'done')
      throw new Error('No unfinished verification workflow is pending.')
    await store.grant(record, {
      repairs: 0, timeMs: request.timeMs, reason: request.reason, at: clock.nowMs(),
    })
    return { ...state, failureReason: undefined }
  }
  if (request.kind === 'grant') {
    const manualFeedback = humanRepairFeedback(record)
    assertTaskRepairAvailable(canRepairReviewedTask(record) ? 'issues_remaining' : report.readiness === 'verified' ? 'verified' : 'needs_manual_confirmation', !!manualFeedback)
    const feedback = [manualFeedback, failureRepairFeedback(record)].filter(Boolean).join('\n\n')
    if (record.humanRepairRequests.some((r) => !r.completed && !r.invocationId))
      throw new Error('A human repair request is already pending.')
    if (feedback)
      record.humanRepairRequests.push({
        identity,
        reportId: report.id,
        feedback,
        at: clock.nowMs(),
        completed: false,
      })
    await store.grant(record, {
      repairs: request.repairs,
      timeMs: request.timeMs,
      reason: request.reason,
      at: clock.nowMs(),
    })
    return state
  }
  if (request.kind === 'revise_criteria') {
    if (
      !request.criteria.length ||
      request.criteria.some((c) => typeof c !== 'string' || !c.trim())
    )
      throw new Error('Criterion revision requires non-empty criteria.')
    record.criteria = request.criteria.map((text, index) => ({
      id: record.criteria[index]?.id ?? `${record.taskId}:AC${index + 1}`,
      text,
    }))
    record.criterionVersion += 1
    delete record.pendingReview
    delete record.pendingCorrection
    delete record.plan
    delete record.report
    await store.write(record)
    return {
      ...state,
      tasks: state.tasks?.map((task, index) =>
        index === state.currentTaskIndex
          ? { ...task, acceptanceCriteria: request.criteria }
          : task
      ),
      verificationReadiness: undefined,
      lastVerificationReportPath: undefined,
    }
  }
  await assertCurrentSourceEvidence(report,state.repositoryRoot,dirname(store.file))
  record.decisions.push({
    kind: 'approve',
    identity,
    reportId: report.id,
    obligations: report.unresolved,
    reason: manualReview.failureReviewCompletedAt !== undefined
      ? 'All manual review steps passed after the user accepted or dismissed every finding.'
      : report.readiness === 'verified'
      ? 'All requirements verified.'
      : 'All manual review steps passed; the user verified the task despite incomplete automated evidence.',
    at: clock.nowMs(),
  })
  await store.write(record)
  return {
    ...state,
    taskApproved: true,
    taskApprovedAt: clock.now(),
  }
}

export async function assertAcceptedReport(
  state: EpicDomainState,
  clock: EpicClock
): Promise<HumanReviewReport> {
  const record = await new VerificationStore(
    taskVerificationPath(state),
    clock
  ).read()
  const report = record.report
  const decision = record.decisions.at(-1)
  if (
    !report ||
    !decision ||
    decision.kind !== 'approve' ||
    decision.identity !== report.identity ||
    decision.reportId !== report.id
  )
    throw new Error(
      'Checkpoint requires acceptance of the current attempt and report.'
    )
  assertManualReviewTask(state, currentManualReview(record))
  if (!canApproveTask(record))
    throw new Error(
      'Checkpoint requires a completed review checklist and no actionable failures or likely failures.'
    )
  await assertCurrentSourceEvidence(report,state.repositoryRoot,dirname(taskVerificationPath(state)))
  return report
}
