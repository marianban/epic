import type { ProbeReport } from './types.ts'
import { redactSecrets } from './tools.ts'
import type {
  VerificationOperation,
  VerificationPlan,
  TaskVerificationRecord,
} from './verification-types.ts'

export function priorCorrection(
  record: TaskVerificationRecord,
  plan: VerificationPlan,
  id: string
) {
  return record.cycles
    .filter(
      (c) =>
        c.plan?.version === plan.version &&
        c.plan.criterionVersion === plan.criterionVersion
    )
    .flatMap((c) => c.commandCorrections ?? [])
    .reverse()
    .find((c) => c.obligationId === id)
}

export function reportableCommands({
  record,
  invocationId,
}: NonNullable<VerificationOperation['repair']>): string[] {
  const { plan, schedule } = record
  const target = schedule.queue[0]
  if (!plan || schedule.repairInvocationId !== invocationId || !target)
    return []
  const targets = new Set([
    target.id,
    ...(record.invocations.find((i) => i.id === invocationId)
      ?.additionalRepairIds ?? []),
  ])
  const latest = (id: string) =>
    [...record.cycles]
      .reverse()
      .find(
        (c) =>
          c.completed &&
          !c.invalidated &&
          c.plan?.version === plan.version &&
          c.plan.criterionVersion === plan.criterionVersion &&
          c.evidence.some((e) => e.criterionId === id)
      )
  return plan.obligations
    .filter(
      (o) =>
        targets.has(o.criterionId) &&
        o.execution &&
        !o.steps &&
        latest(o.criterionId)?.evidence.some(
          (e) => e.obligationId === o.id && e.outcome === 'fail'
        ) &&
        !priorCorrection(record, plan, o.id)
    )
    .map((o) => o.id)
}

export function probeFields(value: unknown): {
  suspectedFaultyProbe?: ProbeReport
} {
  if (value === undefined) return {}
  if (
    !value ||
    typeof value !== 'object' ||
    !('obligationId' in value) ||
    typeof value.obligationId !== 'string' ||
    !value.obligationId.trim() ||
    !('evidence' in value) ||
    typeof value.evidence !== 'string' ||
    !value.evidence.trim()
  )
    throw new Error(
      'A suspected faulty probe requires an obligation ID and evidence.'
    )
  return {
    suspectedFaultyProbe: {
      obligationId: value.obligationId,
      evidence: redactSecrets(value.evidence),
    },
  }
}
