import { executeManualReviewAction } from './dashboard/manual-review-actions.ts'
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent'
import {
  continuePlanReview,
  resumeEpic,
  startEpic,
  epicStatus,
  continueTaskReview,
  submitTaskDecision,
} from './epic.ts'
import {
  EPIC_STATUS_REFRESH_INTERVAL_MS,
  type EpicStatusWidgetLifecycle,
  registerEpicStatusWidget,
} from './dashboard/widget-lifecycle.ts'
import { EPIC_COMMANDS } from './commands.ts'
import {
  APPROVE_TASK_RESULTS_ACTION,
  CONTINUE_PLAN_ACTION,
  CONTINUE_TASK_REVIEW_ACTION,
} from './dashboard/projection.ts'
import type { DashboardAction } from './dashboard/types.ts'

export async function executeEpicDashboardAction(
  action: DashboardAction,
  ctx: ExtensionContext,
  lifecycle: EpicStatusWidgetLifecycle
): Promise<void> {
  if (action.disabled) throw new Error('This action is disabled.')
  if (action.manualReview) {
    await executeManualReviewAction(action, ctx)
    return
  }
  switch (action.id) {
    case CONTINUE_PLAN_ACTION.id:
      await continuePlanReview(ctx)
      return
    case CONTINUE_TASK_REVIEW_ACTION.id:
      await continueTaskReview(ctx)
      return
    case APPROVE_TASK_RESULTS_ACTION.id:
      await submitTaskDecision(ctx, { kind: 'approve' })
      return
    case EPIC_COMMANDS.resume:
      await resumeEpic(ctx)
      lifecycle.show(ctx)
      return
    default:
      throw new Error(`Unsupported dashboard action: ${action.id}`)
  }
}

export default function epicExtension(pi: ExtensionAPI): void {
  const widgetLifecycle = registerEpicStatusWidget(
    pi,
    EPIC_STATUS_REFRESH_INTERVAL_MS,
    (action, ctx) => executeEpicDashboardAction(action, ctx, widgetLifecycle)
  )

  pi.registerCommand(EPIC_COMMANDS.start, {
    description: 'Start a deterministic human-gated epic',
    handler: async (args, ctx) => startEpic(args, ctx),
  })
  pi.registerCommand(EPIC_COMMANDS.status, {
    description: 'Show active epic state',
    handler: async (_args, ctx) => epicStatus(ctx),
  })
  pi.registerCommand(EPIC_COMMANDS.resume, {
    description: 'Resume the persisted epic',
    handler: async (_args, ctx) => {
      await resumeEpic(ctx)
      widgetLifecycle.show(ctx)
    },
  })
}
