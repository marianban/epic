import type {
  BrowserCaseResult,
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'
import { assertSuspectedFailure } from './evidence-outcome.ts'
import type {
  EvidenceOutcome,
  VerificationObligation,
} from './verification-types.ts'

export function caseOutcome(outcomes: EvidenceOutcome[]): EvidenceOutcome {
  for (const outcome of ['fail', 'likely-fail', 'inconclusive'] as const)
    if (outcomes.includes(outcome)) return outcome
  return 'pass'
}

export function hasMeasurement(probe: BrowserProbe, evidenceId: string) {
  if (probe.images.some((image) => image.id === evidenceId)) return true
  const observation = probe.observations.find((item) => item.id === evidenceId)
  if (!observation || observation.kind === 'fixture') return false
  const step = probe.steps[observation.stepIndex]
  if (!step || step.action === 'fixture' || step.action === 'visible')
    return false
  return (
    step.action !== 'inspect' ||
    !/^\s*(?:true|\(true\))\s*;?\s*$/.test(step.expression)
  )
}

function validateCase(
  result: BrowserCaseResult,
  keys: string[],
  conclusion: BrowserConclusion,
  probes: BrowserProbe[]
) {
  const { caseId, outcome, gap, evidence } = result
  if (!['pass', 'fail', 'likely-fail', 'inconclusive'].includes(outcome))
    throw new Error('Invalid outcome for case ' + caseId)
  assertSuspectedFailure(outcome, result.suspectedFailure)
  if (
    outcome === 'inconclusive'
      ? typeof gap !== 'string' || !gap.trim()
      : gap !== undefined
  )
    throw new Error(
      'Describe the evidence gap for each inconclusive case only: ' + caseId
    )
  if (!Array.isArray(evidence))
    throw new Error('Missing evidence list for case ' + caseId)
  for (const ref of evidence) {
    const probe = probes.find((p) => p.id === ref.probeId)
    const label = `Case ${caseId}, evidence key ${ref.key}`
    if (!keys.includes(ref.key))
      throw new Error(
        `${label}: use an exact specification evidence key from ${JSON.stringify(keys)}.`
      )
    if (!probe)
      throw new Error(
        `${label}: unknown current probe ${ref.probeId}; use the id of the probe that returned the measurement.`
      )
    if (!hasMeasurement(probe, ref.evidenceId))
      throw new Error(
        `${label}: current probe ${probe.id} did not supply a usable measurement or image with ID ${ref.evidenceId}.`
      )
    if (!conclusion.evidenceIds.includes(ref.evidenceId))
      throw new Error(`${label}: include ${ref.evidenceId} in evidenceIds.`)
    const properties = conclusion.observations
      .filter((o) => o.evidenceId === ref.evidenceId)
      .map((o) => o.property)
    if (properties.filter((property) => property === ref.property).length !== 1)
      throw new Error(
        `${label}: property must match exactly one structured observation for ${ref.evidenceId}. Submitted properties: ${JSON.stringify(properties)}.`
      )
  }
  if (outcome === 'likely-fail' && !evidence.length)
    throw new Error(
      'Case ' + caseId + ' requires measured evidence of the suspected failure.'
    )
  if (outcome === 'pass' || outcome === 'fail') {
    const missing = keys.filter(
      (key) => !evidence.some((ref) => ref.key === key)
    )
    if (missing.length)
      throw new Error(
        `Case ${caseId} lacks required evidence: ${missing.join(', ')}.`
      )
  }
}

export function assertBrowserCases(
  obligation: VerificationObligation,
  conclusion: BrowserConclusion,
  probes: BrowserProbe[]
) {
  const spec = obligation.specification
  if (!spec) {
    if (conclusion.caseResults !== undefined)
      throw new Error('Case results require a structured specification.')
    return
  }
  const results = conclusion.caseResults
  if (!Array.isArray(results))
    throw new Error('Supply caseResults for ' + obligation.id)
  if (!Array.isArray(conclusion.observations))
    throw new Error('Supply structured observations for the cases.')
  const pending = new Set(spec.cases.map((item) => item.id))
  for (const result of results) {
    if (!pending.delete(result.caseId))
      throw new Error('Duplicate or unknown case ' + result.caseId)
    validateCase(result, spec.evidence, conclusion, probes)
  }
  if (pending.size)
    throw new Error('Missing case results: ' + [...pending].join(', '))
  const expected = caseOutcome(results.map(item => item.outcome))
  if (expected !== conclusion.outcome)
    throw new Error(
      `Conclusion outcome ${conclusion.outcome} disagrees with case results. Expected ${expected} from ` +
      results.map(item => `${item.caseId}=${item.outcome}`).join(', ') + '.'
    )
}
