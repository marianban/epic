import { isDeepStrictEqual } from 'node:util'
import { evaluateCriteria } from './criterion-evaluation.ts'
import type {
  TaskVerificationRecord,
  VerificationCycle,
} from './verification-types.ts'

function matchesPlan(record: TaskVerificationRecord, cycle: VerificationCycle) {
  const plan = record.plan
  return (
    !cycle.invalidated &&
    plan &&
    cycle.plan &&
    cycle.plan.criterionVersion === record.criterionVersion &&
    cycle.plan.version === plan.version &&
    cycle.plan.obligations.every((o) =>
      isDeepStrictEqual(
        o,
        plan.obligations.find((current) => current.id === o.id)
      )
    )
  )
}

// A repair may be followed by several targeted checks before any full cycle.
// Only observations travel between attempts. Completion and review gates stay local.
export function progressCycle(
  record: TaskVerificationRecord,
  latest: VerificationCycle
): VerificationCycle {
  if (
    latest.kind === 'initial_full' ||
    (latest.completed && latest.kind === 'final_full') ||
    !matchesPlan(record, latest)
  )
    return latest
  const cycles = [latest]
  for (let i = record.cycles.indexOf(latest) - 1; i >= 0; i--) {
    const prior = record.cycles[i]
    if (
      prior.candidateRevision !== latest.candidateRevision ||
      !matchesPlan(record, prior)
    )
      break
    if (prior.completed) cycles.unshift(prior)
    if (prior.kind !== 'targeted') break
  }
  if (cycles.length === 1) return latest
  const evidence = new Map<string, VerificationCycle['evidence'][number]>()
  for (const cycle of cycles) {
    for (const entry of cycle.evidence) {
      if (entry.gap !== 'not_attempted' || !evidence.has(entry.obligationId))
        evidence.set(entry.obligationId, entry)
    }
  }
  return {
    ...latest,
    plan: record.plan,
    evidence: [...evidence.values()],
    evidenceReviews: cycles.flatMap((c) => c.evidenceReviews),
    probes: cycles.flatMap((c) => c.probes ?? []),
    artifacts: [...new Set(cycles.flatMap((c) => c.artifacts))],
  }
}

export function progressCriteria(
  record: TaskVerificationRecord,
  identity: string,
  cycle: VerificationCycle | undefined
) {
  const criteria = evaluateCriteria(record, identity, cycle)
  if (
    !cycle ||
    cycle.completed ||
    cycle.kind === 'initial_full' ||
    !matchesPlan(record, cycle)
  )
    return criteria
  // Historical results explain missing observations but never satisfy a current obligation.
  for (
    let i = record.cycles.findIndex((c) => c.id === cycle.id) - 1;
    i >= 0;
    i--
  ) {
    const prior = record.cycles[i]
    if (!matchesPlan(record, prior)) break
    if (prior.completed && prior.candidateRevision < cycle.candidateRevision) {
      const previous = evaluateCriteria(
        record,
        prior.identity,
        progressCycle(record, prior)
      )
      for (const [index, criterion] of criteria.entries()) {
        const earlier = previous[index]
        if (
          criterion.status !== 'not_met' &&
          criterion.evidence.some(
            (e) =>
              e.gap === 'not_attempted' &&
              earlier.evidence.some(
                (old) =>
                  old.obligationId === e.obligationId &&
                  old.gap !== 'not_attempted'
              )
          )
        ) {
          criterion.revalidation = {
            revision: prior.candidateRevision,
            status: earlier.status,
          }
        }
      }
      break
    }
    if (prior.kind === 'initial_full') break
  }
  return criteria
}
