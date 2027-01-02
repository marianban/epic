import type { BrowserValidation } from './browser-validation.ts'
import type {
  BrowserCaseResult,
  BrowserConclusion,
  BrowserProbe,
  ConclusionObservation,
} from './browser-evidence-types.ts'
import type {
  BrowserStep,
  VerificationObligation,
} from './verification-types.ts'

type CaseJudgment = Omit<BrowserCaseResult, 'evidence'> &
  Partial<Pick<BrowserCaseResult, 'evidence'>>
export type BrowserJudgment = Omit<
  BrowserConclusion,
  'observations' | 'evidenceIds' | 'basis' | 'caseResults'
> &
  Partial<Pick<BrowserConclusion, 'observations' | 'evidenceIds' | 'basis'>> & {
    caseResults?: CaseJudgment[]
  }

export function validateMeasurement(
  step: BrowserStep,
  obligation: VerificationObligation
) {
  if (!('measurement' in step)) return
  if (step.action !== 'observe' && step.action !== 'playwright')
    throw new Error('Declare measurement only on observe or playwright steps.')
  const spec = obligation.specification
  if (!step.measurement) throw new Error('Missing measurement declaration.')
  const { caseId, keys } = step.measurement
  if (!spec) {
    if (caseId !== undefined)
      throw new Error(
        'A measurement caseId requires a structured specification.'
      )
    return
  }
  if (!spec.cases.some((item) => item.id === caseId))
    throw new Error(
      'Use a measurement caseId from ' +
        JSON.stringify(spec.cases.map((item) => item.id))
    )
  if (keys.some((key) => !spec.evidence.includes(key)))
    throw new Error(
      'Use measurement keys from ' + JSON.stringify(spec.evidence)
    )
}

export function currentBrowserProbes(
  probes: BrowserProbe[],
  obligation: VerificationObligation,
  scope: Pick<BrowserProbe, 'invocationId' | 'identity' | 'attempt'>
) {
  return probes.filter(
    (p) =>
      p.obligationId === obligation.id &&
      p.criterionId === obligation.criterionId &&
      p.invocationId === scope.invocationId &&
      p.identity === scope.identity &&
      p.attempt === scope.attempt
  )
}

interface Reading extends ConclusionObservation {
  caseId?: string
  probeId: string
}

function measuredValue(value: unknown, key: string, count: number) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (!Object.hasOwn(value, key)) return
    value = (value as Record<string, unknown>)[key]
  } else if (count !== 1) return
  if (
    value === undefined ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    return
  return JSON.stringify(value)
}

// Only the parent reads values and assigns citations. Repeated samples on the same
// subject in one execution form a series, including any contrary measurements.
export function collectMeasurements(
  obligation: VerificationObligation,
  probes: BrowserProbe[]
) {
  const readings: Reading[] = []
  const problems: string[] = []
  for (const probe of probes) {
    for (const [index, step] of probe.steps.entries()) {
      if (
        (step.action !== 'observe' && step.action !== 'playwright') ||
        !step.measurement
      )
        continue
      const { caseId, target, targetIdentity, keys } = step.measurement
      const sample = probe.observations.find(
        (o) => o.stepIndex === index && o.kind === 'observation'
      )
      for (const property of keys) {
        const value =
          sample && measuredValue(sample.value, property, keys.length)
        if (!sample || value === undefined) {
          problems.push(
            `Step ${index} must return ${property} as a JSON measurement.`
          )
          continue
        }
        readings.push({
          caseId,
          target,
          targetIdentity,
          property,
          value,
          probeId: probe.id,
          evidenceId: sample.id,
        })
      }
    }
  }
  const spec = obligation.specification
  const cases = spec ? spec.cases.map((c) => c.id) : [undefined]
  const coverage = cases.map((caseId) => {
    const group = readings.filter((r) => r.caseId === caseId)
    const keys = spec?.evidence ?? [...new Set(group.map((r) => r.property))]
    const missing = keys.filter((key) => !group.some((r) => r.property === key))
    const ambiguous = keys.filter((key) => {
      const matches = group.filter((r) => r.property === key)
      return matches.some(
        (r) =>
          r.probeId !== matches[0].probeId ||
          r.target !== matches[0].target ||
          r.targetIdentity !== matches[0].targetIdentity
      )
    })
    return { caseId, missing, ambiguous }
  })
  return {
    readings,
    coverage: {
      cases: coverage,
      problems,
      complete:
        readings.length > 0 &&
        !problems.length &&
        coverage.every((c) => !c.missing.length && !c.ambiguous.length),
    },
  }
}

export function assembleConclusion(
  judgment: BrowserJudgment,
  obligation: VerificationObligation,
  probes: BrowserProbe[],
  issues: BrowserValidation
): BrowserConclusion {
  if (
    judgment.caseResults !== undefined &&
    !Array.isArray(judgment.caseResults)
  ) {
    issues.add(
      'INVALID_CASES',
      'caseResults',
      'Supply caseResults as an array.'
    )
    judgment = { ...judgment, caseResults: [] }
  }
  if (
    judgment.observations !== undefined ||
    judgment.evidenceIds !== undefined
  ) {
    if (
      !Array.isArray(judgment.observations) ||
      !Array.isArray(judgment.evidenceIds) ||
      !judgment.basis
    )
      issues.add(
        'INCOMPLETE_CITATIONS',
        'conclusion',
        'Incompatible browser conclusion: explicit citations require observations, evidenceIds and basis together.'
      )
    return {
      ...judgment,
      observations: Array.isArray(judgment.observations)
        ? judgment.observations
        : [],
      evidenceIds: Array.isArray(judgment.evidenceIds)
        ? judgment.evidenceIds
        : [],
    } as BrowserConclusion
  }
  for (const [index, item] of (judgment.caseResults ?? []).entries()) {
    if (item?.evidence !== undefined)
      issues.add(
        'UNEXPECTED_CITATIONS',
        `caseResults[${index}].evidence`,
        'Omit case evidence for automatic measurements or supply full explicit citations.'
      )
  }
  const { readings, coverage } = collectMeasurements(obligation, probes)
  for (const item of coverage.cases)
    if (item.ambiguous.length)
      issues.add(
        'AMBIGUOUS_EVIDENCE',
        'measurement',
        `Use browser_conclude_explicit for ambiguous evidence in ${item.caseId ?? obligation.id}: ${item.ambiguous.join(', ')}.`
      )
  for (const problem of coverage.problems)
    issues.add('INVALID_MEASUREMENT', 'measurement', problem)
  if (!readings.length && judgment.outcome !== 'inconclusive')
    issues.add(
      'NO_MEASUREMENTS',
      'measurement',
      'No named measurements for this obligation in this invocation. Declare measurement on observe or playwright steps, or use browser_conclude_explicit for existing unnamed observations or images.'
    )
  const cases =
    judgment.caseResults ??
    (judgment.outcome === 'pass'
      ? obligation.specification?.cases.map(({ id }) => ({
          caseId: id,
          outcome: judgment.outcome,
        }))
      : undefined)
  return {
    ...judgment,
    basis: judgment.basis ?? 'observations',
    evidenceIds: [...new Set(readings.map((r) => r.evidenceId))],
    observations: readings.map(
      ({ target, targetIdentity, property, value, evidenceId }) => ({
        target,
        targetIdentity,
        property,
        value,
        evidenceId,
      })
    ),
    caseResults: cases?.map((item) => ({
      ...item,
      evidence: readings
        .filter((r) => r.caseId === item?.caseId)
        .map(({ property, probeId, evidenceId }) => ({
          key: property,
          probeId,
          evidenceId,
          property,
        })),
    })),
  }
}
