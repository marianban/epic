import { BrowserValidation } from './browser-validation.ts'
import type {
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validateReviewFields(c: BrowserConclusion, issues: BrowserValidation) {
  if (!Array.isArray(c.observations) || !c.selfCheck)
    issues.add(
      'MISSING_REVIEW',
      'conclusion',
      'Incompatible browser conclusion: structured observations and selfCheck are required; no migration was applied.'
    )
  const observations = Array.isArray(c.observations) ? c.observations : []
  for (const [index, o] of observations.entries()) {
    const path = `observations[${index}]`
    const missing = (
      ['target', 'targetIdentity', 'evidenceId', 'property', 'value'] as const
    ).filter((field) => !nonEmpty(o?.[field]))
    if (missing.length)
      issues.add(
        'INVALID_OBSERVATION',
        path,
        'Structured observations require ' + missing.join(', ') + '.'
      )
    if (o && !c.evidenceIds.includes(o.evidenceId))
      issues.add(
        'UNCITED_OBSERVATION',
        path + '.evidenceId',
        'Structured observations must reference cited evidence IDs.'
      )
  }
  if (c.selfCheck) {
    const missing: string[] = (
      ['alternativeExplanation', 'counterEvidence', 'reasoning'] as const
    ).filter((field) => !nonEmpty(c.selfCheck[field]))
    if (typeof c.selfCheck.wouldPassIfBroken !== 'boolean')
      missing.push('wouldPassIfBroken')
    if (missing.length)
      issues.add(
        'INVALID_SELF_CHECK',
        'selfCheck',
        'Self-check requires ' + missing.join(', ') + '.'
      )
    if (c.outcome === 'pass' && c.selfCheck.wouldPassIfBroken === true)
      issues.add(
        'NON_DISCRIMINATING_PROBE',
        'selfCheck.wouldPassIfBroken',
        'A probe that would pass if the expected behavior were broken cannot establish a pass; strengthen the probe or report likely-fail/inconclusive.'
      )
  }
  if (c.outcome !== 'inconclusive' && !observations.length)
    issues.add(
      'MISSING_TARGET',
      'observations',
      'Pass/fail/likely-fail requires structured observations of the target.'
    )
  return observations.filter(Boolean)
}

export function assertConclusionReview(c: BrowserConclusion): void {
  const issues = new BrowserValidation()
  validateReviewFields(c, issues)
  issues.assertValid()
}

export function validateConclusionObservations(
  c: BrowserConclusion,
  probes: BrowserProbe[],
  issues: BrowserValidation
): void {
  const observations = validateReviewFields(c, issues)
  const records = probes.flatMap((p) => [
    ...p.images.map((i) => ({ ...i, probeId: p.id })),
    ...p.observations
      .filter((o) => o.kind !== 'fixture')
      .map((o) => ({ ...o, probeId: p.id })),
  ])
  if (observations.some((o) => !records.some((r) => r.id === o.evidenceId)))
    issues.add(
      'INVALID_OBSERVATION_ID',
      'observations',
      'Structured observations require image or non-fixture observation IDs, not probe IDs.'
    )
  const observed = new Set(observations.map((o) => o.evidenceId))
  const missing = records.filter(
    (r) => c.evidenceIds.includes(r.id) && !observed.has(r.id)
  )
  if (missing.length)
    issues.add(
      'MISSING_OBSERVATIONS',
      'observations',
      `Provide structured observations for every cited measurement/image. Missing evidence IDs: ${missing.map((r) => r.id).join(', ')}.`
    )
  if (c.outcome !== 'inconclusive' && c.basis === 'motion') {
    const temporalTarget = observations.some((before) =>
      observations.some((after) => {
        if (
          before.target !== after.target ||
          before.targetIdentity !== after.targetIdentity ||
          before.property !== after.property
        )
          return false
        const a = records.find((r) => r.id === before.evidenceId)
        const b = records.find((r) => r.id === after.evidenceId)
        return a && b && a.probeId === b.probeId && a.timestamp < b.timestamp
      })
    )
    if (!temporalTarget)
      issues.add(
        'MOTION_TARGET',
        'observations',
        'Motion requires observations of the same target identity and property at different times in the same probe.'
      )
  }
}
