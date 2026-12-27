import { reviewedCaseEvidence } from './browser-case-review.ts'
import { repairUsage } from './repair-allowance.ts'
import { repairInstructions } from './verification-schedule.ts'
import type {
  TaskVerificationRecord,
  VerificationWorkItem,
} from './verification-types.ts'

export function repairDiagnosis(
  record: TaskVerificationRecord,
  item: VerificationWorkItem
) {
  const prior = record.invocations.filter(
    (i) =>
      i.repairItemId === item.id || i.additionalRepairIds?.includes(item.id)
  )
  const history = record.cycles.flatMap((c) => {
    if (
      !c.completed ||
      c.invalidated ||
      c.plan?.version !== record.plan?.version ||
      c.plan?.criterionVersion !== record.plan?.criterionVersion
    )
      return []
    const evidence = c.evidence.filter(
      (e) => e.criterionId === item.criterionId
    ).map(e => reviewedCaseEvidence(c, e))
    const checks = [c.fast, c.full].flatMap(
      (s) =>
        s?.checks.filter((check) => 'check:' + check.name === item.id) ?? []
    )
    const finding = c.review?.findings.find((f) => 'review:' + f.id === item.id)
    const observations = [
      ...evidence.map((e) => [e.obligationId, e.expected, e.outcome, e.actual]),
      ...checks.map((check) => [
        check.name,
        check.exitCode,
        check.stderrPreview,
        check.stdoutPreview,
      ]),
      ...(item.kind === 'smoke' && c.smoke
        ? [c.smoke.findings.map((f) => f.message)]
        : []),
      ...(finding
        ? [[finding.message, finding.failureScenario, finding.requiredFix]]
        : []),
    ]
    if (!observations.length) return []
    const reviewer = c.review?.acceptanceCriteria.find(
      (a) =>
        a.criterion === item.id ||
        a.criterion === record.criteria.find((k) => k.id === item.id)?.text
    )
    return [
      {
        revision: c.candidateRevision,
        observations,
        artifacts: c.artifacts,
        disputed:
          reviewer?.status === 'met' &&
          evidence.some(
            (e) => e.outcome === 'fail' || e.outcome === 'likely-fail'
          ),
      },
    ]
  })
  const latest = history.at(-1)
  const unchanged = new Set<number>()
  for (const entry of [...history].reverse()) {
    if (
      JSON.stringify(entry.observations) !==
      JSON.stringify(latest?.observations)
    )
      break
    unchanged.add(entry.revision)
  }
  const grant = [...record.grants].reverse().find((g) => g.repairs > 0)
  const grantedAfter = record.invocations.findIndex(
    (i) => i.id === grant?.afterInvocationId
  )
  const lastAttempt = prior.at(-1)
  const freshGrant =
    lastAttempt && grantedAfter >= record.invocations.indexOf(lastAttempt)
  const constraints = record.findingReviews.flatMap(
    (r) =>
      r.result.repairGroups
        ?.filter((g) => g.ids.includes(item.id))
        .map((g) => g.constraints) ?? []
  )

  const conflicts = history.filter((h) => h.disputed).length
  const next =
    conflicts >= 2 && latest?.disputed
      ? 'Reconcile verifier and reviewer evidence against the approved contract before editing.'
      : prior.length === 0
        ? 'Make a focused repair with explicit success conditions.'
        : prior.length === 1
          ? 'Explain why the previous change failed and identify new evidence.'
          : prior.length === 2
            ? 'Investigate the root cause using installed source, runtime measurements and contracts.'
            : 'Provide an independent diagnosis. Continue only with materially new evidence.'
  return {
    id: item.id,
    attempt: prior.length + 1,
    remaining: record.repairsPerItemLimit - prior.length,
    unchangedRevisions: [...unchanged],
    conflicts,
    next,
    constraints,
    stalled: prior.length >= 3 && unchanged.size >= 4 && !freshGrant,
    previousChanges: prior.map(
      (i) =>
        i.implementation?.summary ??
        (i.completed ? 'No change summary' : 'Interrupted')
    ),
    history: history.slice(-4),
  }
}

export function repairPackage(
  record: TaskVerificationRecord,
  target: VerificationWorkItem,
  dismissed: Set<string>
) {
  const latest = record.cycles.at(-1)
  const group =
    latest?.completed &&
    !latest.invalidated &&
    latest.candidateRevision ===
      record.invocations.filter((i) => i.kind === 'repair').length
      ? latest.review?.repairGroups?.find((g) => g.ids.includes(target.id))
      : undefined
  const eligible = (item: VerificationWorkItem) =>
    item.action === 'repair' &&
    !dismissed.has(item.id) &&
    !repairUsage(record, item.id) &&
    record.repairsPerItemLimit > 0 &&
    group?.ids.includes(item.id)
  const members = eligible(target)
    ? record.schedule.queue.filter(eligible)
    : [target]
  const additional = members.slice(1)
  const reason = additional.length
    ? [
        'Repair only this compatible group. Diagnose each cause once, preserve all constraints and report outcomes by ID. Leave conflicting or risky changes for separate investigation.',
        group?.rationale,
        group?.constraints,
        ...members.map((m) => m.id + ' ' + m.feedback),
      ].join('\n')
    : repairInstructions(target)
  return {
    additional,
    reason:
      reason +
      '\nDo not repeat rejected approaches. State suspected cause, prior failures, changes, evidence and next investigation in your summary.\n' +
      JSON.stringify(members.map((m) => repairDiagnosis(record, m))),
  }
}
