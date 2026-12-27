import { reviewedCaseEvidence } from './browser-case-review.ts'
import { renderPrompt } from './prompt-template.ts'
import type {
  TaskVerificationRecord,
  VerificationCycle,
  VerificationPlan,
  VerificationWorkItem,
} from './verification-types.ts'

export function hasBlockedPrerequisites(cycle: VerificationCycle): boolean {
  for (const suite of [cycle.fast, cycle.full]) {
    if (!suite || (!suite.passed && !suite.checks.some(c => c.required && !c.passed)) ||
      suite.checks.some(c => c.required && !c.passed && [124, 127].includes(c.exitCode))) return true
  }
  return false
}

/** Queue progress is provisional; only a full cycle establishes acceptance. */
export function cycleWork(
  cycle: VerificationCycle,
  plan: VerificationPlan
): VerificationWorkItem[] {
  const work: VerificationWorkItem[] = []
  for (const suite of [cycle.fast, cycle.full]) {
    for (const check of suite?.checks ?? []) {
      if (
        check.required &&
        !check.passed &&
        ![124, 127].includes(check.exitCode)
      )
        work.push({
          id: `check:${check.name}`,
          kind: 'check',
          action: 'repair',
          feedback: JSON.stringify(check),
        })
    }
  }
  if (cycle.smoke?.findings.some((f) => f.category !== 'infrastructure'))
    work.push({
      id: 'check:browser-smoke',
      kind: 'smoke',
      action: 'repair',
      feedback: JSON.stringify(cycle.smoke),
    })
  for (const criterion of plan.criteria) {
    const obligations = plan.obligations.filter(
      (o) => o.criterionId === criterion.id && o.method !== 'human_only'
    )
    if (!obligations.length) continue
    const evidence = cycle.evidence.filter(
      (e) => e.criterionId === criterion.id
    ).map(e => reviewedCaseEvidence(cycle, e))
    const failed = evidence.some((e) => e.outcome === 'fail' || e.outcome === 'likely-fail')
    const pending = obligations.some(
      (o) =>
        !evidence.some((e) => e.obligationId === o.id &&
          (e.outcome === 'pass' || (e.outcome === 'inconclusive' && e.correctionExhausted)))
    )
    if (pending)
      work.push({
        id: criterion.id,
        criterionId: criterion.id,
        kind: 'criterion',
        action: failed ? 'repair' : 'verify',
        feedback: JSON.stringify({
          criterion,
          evidence,
          problems: cycle.problems,
        }),
      })
  }
  const unique = new Map<string, VerificationWorkItem>()
  for (const item of work) {
    const prior = unique.get(item.id)
    if (prior) prior.feedback += '\n' + item.feedback
    else unique.set(item.id, item)
  }
  return [...unique.values()]
}

/** Recheck outstanding failures after any other repair, including across resume.
 * Replace items instead of mutating the targets retained in historical cycles. */
export function refreshQueuedCriteria(record: TaskVerificationRecord): void {
  const { schedule } = record
  if (schedule.repairInvocationId || schedule.phase !== 'targeted') return
  const revision = record.invocations.filter(i => i.kind === 'repair').length
  const currentFailures = new Set<string>()
  for (const cycle of record.cycles) {
    if (!cycle.completed || cycle.invalidated || cycle.candidateRevision !== revision) continue
    for (const entry of cycle.evidence) {
      const evidence = reviewedCaseEvidence(cycle, entry)
      if (evidence.outcome === 'fail' || evidence.outcome === 'likely-fail')
        currentFailures.add(evidence.criterionId)
    }
  }
  schedule.queue = schedule.queue.map(item =>
    item.kind === 'criterion' && item.action === 'repair' && !currentFailures.has(item.id)
      ? { ...item, action: 'verify', feedback: 'Recheck this criterion on the current revision before considering repair.' }
      : item
  )
}

export function selectedPlan(
  plan: VerificationPlan,
  item: VerificationWorkItem,
  additional?: VerificationWorkItem[]
): VerificationPlan {
  const ids = new Set([item, ...(additional ?? [])].map(i => i.criterionId))
  return {
    ...plan,
    criteria: plan.criteria.filter((c) => ids.has(c.id)),
    obligations: plan.obligations.filter(
      (o) => ids.has(o.criterionId)
    ),
  }
}

export function deferExhaustedRepair(record: TaskVerificationRecord, target: VerificationWorkItem): void {
  const schedule = record.schedule
  if (schedule.queue[0]?.id !== target.id || target.action !== 'repair')
    throw new Error('Exhausted repair does not match the persisted queue.')
  schedule.queue.shift()
  schedule.deferred = schedule.deferred.filter(item => item.id !== target.id)
  schedule.deferred.push(target)
  schedule.phase = schedule.queue.length ? 'targeted' : schedule.finalRequired ? 'final_full' : 'done'
}

export function processVerificationCycle(
  record: TaskVerificationRecord,
  cycle: VerificationCycle
): void {
  if (!record.plan)
    throw new Error('Cannot schedule verification without an approved plan.')
  if (!cycle.completed)
    throw new Error('Cannot schedule an incomplete verification cycle.')
  const schedule = record.schedule
  const work = cycleWork(cycle, cycle.plan ?? record.plan)
  if (cycle.kind !== 'targeted') {
    schedule.queue =
      cycle.kind === 'final_full'
        ? work.filter((w) => w.action === 'repair')
        : work
    schedule.deferred =
      cycle.kind === 'final_full'
        ? work.filter((w) => w.action === 'verify')
        : []
    if (cycle.kind === 'final_full') schedule.finalRequired = false
  } else {
    const target = cycle.target
    if (!target || schedule.queue[0]?.id !== target.id)
      throw new Error(
        'Targeted verification does not match the persisted queue.'
      )
    const assessed = new Set([target, ...(cycle.additionalTargets ?? [])].map(item => item.id))
    // Required checks run on every revision. Replace their stale results too.
    schedule.queue = schedule.queue.filter(item => (item.kind === 'semantic' || !assessed.has(item.id)) &&
      item.kind !== 'check' && !(item.kind === 'smoke' && cycle.smoke))
    const remaining = work.filter(
      (w) => !schedule.queue.some((q) => q.id === w.id)
    )
    for (const item of remaining) {
      // One evidence-only attempt per gap per round. Observed contradictions enter repair.
      if (item.action === 'verify') {
        schedule.deferred = schedule.deferred.filter((d) => d.id !== item.id)
        schedule.deferred.push(item)
      } else schedule.queue.push(item)
    }
    schedule.queue.sort(
      (a, b) => Number(b.kind === 'check') - Number(a.kind === 'check')
    )
  }
  // Semantic work is authoritative in the registry, not the wording of this cycle's review.
  const active = record.findings.filter(f => f.status === 'open' && f.feedback.severity !== 'suggestion')
  const semantic = new Map(active.map(f => [`review:${f.id}`, {
    id: `review:${f.id}`, kind: 'semantic' as const, action: 'repair' as const, feedback: JSON.stringify(f.feedback),
  }]))
  schedule.queue = schedule.queue.flatMap(item => {
    if (item.kind !== 'semantic') return [item]
    const updated = semantic.get(item.id)
    semantic.delete(item.id)
    return updated ? [updated] : []
  })
  schedule.queue.push(...semantic.values())
  delete schedule.repairInvocationId
  schedule.processedCycleId = cycle.id
  schedule.phase = schedule.queue.length
    ? 'targeted'
    : schedule.finalRequired
      ? 'final_full'
      : 'done'
  refreshQueuedCriteria(record)
}

export function repairInstructions(item: VerificationWorkItem): string {
  return renderPrompt('sections/targeted-repair', {
    workItemId: item.id,
    workItemKind: item.kind,
    repairFeedback: item.feedback,
  })
}
