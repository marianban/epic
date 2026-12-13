import { VerificationStore, taskVerificationPath } from '../verification-store.ts'
import { loadEpicEvents, loadOptionalActiveEpic } from '../persistence.ts'
import { activeAgentRuns } from '../agent-activity.ts'
import { recoverInterruptedAgentRuns } from '../agent-recovery.ts'
import { isEpicOperationActive } from '../operation-status.ts'
import { DashboardState } from './state.ts'
import { projectActorSystemSnapshot } from '../machines/actor-system-projection.ts'
import { domainFromActorSnapshot } from '../domain-validation.ts'
import { resolveEpicConfiguration } from '../configuration.ts'
import { resolveAgentProfiles } from '../agent-profiles.ts'

const TERMINAL_STAGES = new Set(['completed', 'failed'])

export async function loadActiveDashboardState(
  repositoryRoot: string,
  now: string
): Promise<DashboardState | undefined> {
  const envelope = await loadOptionalActiveEpic(repositoryRoot)
  if (envelope === undefined) return undefined
  const snapshot = envelope.snapshot as {
    value: unknown
    children?: Record<string, unknown>
  }
  const domain = domainFromActorSnapshot(snapshot)
  const boundary = projectActorSystemSnapshot(snapshot)
  const configuration = await resolveEpicConfiguration(repositoryRoot)
  const activeOperation = isEpicOperationActive(envelope.epicId)
  const nowMs = Date.parse(now)
  if (Number.isNaN(nowMs)) {
    throw new Error(`Dashboard timestamp is invalid: ${now}`)
  }
  const liveRuns = activeAgentRuns(repositoryRoot, envelope.epicId, nowMs)
  if (!activeOperation) {
    await recoverInterruptedAgentRuns(domain, now, nowMs, liveRuns)
  }

  const showVerification = boundary.stage === 'verifying_acceptance' ||
    boundary.stage === 'finalizing_report' ||
    (boundary.stage === 'awaiting_task_review' && domain.lastVerificationReportPath)
  const verificationRecord = showVerification
    ? await new VerificationStore(taskVerificationPath(domain), { now: () => now, nowMs: () => nowMs }).read()
    : undefined
  return DashboardState.fromRun({
    verificationRecord,
    domain,
    metadata: envelope,
    boundary,
    events: await loadEpicEvents(
      domain
    ),
    agentProfiles: resolveAgentProfiles(configuration),
    activeAgentRuns: liveRuns,
    activeOperation,
    ...(TERMINAL_STAGES.has(boundary.stage)
      ? { completedAt: envelope.updatedAt }
      : {}),
    now,
  })
}
