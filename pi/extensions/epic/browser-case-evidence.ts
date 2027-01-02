import { BrowserValidation } from './browser-validation.ts'
import type {
  BrowserCaseResult,
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'
import { suspectedFailureProblem } from './evidence-outcome.ts'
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

export function caseObservations(
  observations: BrowserConclusion['observations'],
  ref: BrowserCaseResult['evidence'][number]
) {
  return observations.filter(
    (o) => o?.evidenceId === ref.evidenceId &&
      (ref.targetIdentity === undefined || o.targetIdentity === ref.targetIdentity)
  )
}

function validateCase(
  result: BrowserCaseResult,
  keys: string[],
  conclusion: BrowserConclusion,
  probes: BrowserProbe[],
  issues: BrowserValidation,
  path: string
) {
  const { caseId, outcome, gap, evidence } = result
  if (!['pass', 'fail', 'likely-fail', 'inconclusive'].includes(outcome))
    issues.add(
      'INVALID_OUTCOME',
      path + '.outcome',
      'Invalid outcome for case ' + caseId
    )
  const problem = suspectedFailureProblem(outcome, result.suspectedFailure)
  if (problem)
    issues.add('SUSPECTED_FAILURE', path + '.suspectedFailure', problem)
  if (
    outcome === 'inconclusive'
      ? typeof gap !== 'string' || !gap.trim()
      : gap !== undefined
  )
    issues.add(
      'INVALID_GAP',
      path + '.gap',
      'Describe the evidence gap for each inconclusive case only: ' + caseId
    )
  if (!Array.isArray(evidence))
    return issues.add(
      'MISSING_EVIDENCE',
      path + '.evidence',
      'Missing evidence list for case ' + caseId
    )
  for (const [index, ref] of evidence.entries()) {
    const field = path + '.evidence[' + index + ']'
    if (!ref) {
      issues.add(
        'INVALID_REFERENCE',
        field,
        'Supply a case evidence reference.'
      )
      continue
    }
    const probe = probes.find((p) => p.id === ref.probeId)
    const label = `Case ${caseId}, evidence key ${ref.key}`
    if (!keys.includes(ref.key))
      issues.add(
        'UNKNOWN_KEY',
        field + '.key',
        `${label}: use an exact specification evidence key from ${JSON.stringify(keys)}.`
      )
    if (!probe)
      issues.add(
        'UNKNOWN_PROBE',
        field + '.probeId',
        `${label}: unknown current probe ${ref.probeId}; use the id of the probe that returned the measurement.`
      )
    else if (!hasMeasurement(probe, ref.evidenceId))
      issues.add(
        'INVALID_EVIDENCE',
        field + '.evidenceId',
        `${label}: current probe ${probe.id} did not supply a usable measurement or image with ID ${ref.evidenceId}.`
      )
    if (!conclusion.evidenceIds?.includes(ref.evidenceId))
      issues.add(
        'UNCITED_EVIDENCE',
        field + '.evidenceId',
        `${label}: include ${ref.evidenceId} in evidenceIds.`
      )
    const properties = caseObservations(conclusion.observations ?? [], ref)
      .map((o) => o.property)
    if (properties.filter((property) => property === ref.property).length !== 1)
      issues.add(
        'PROPERTY_MISMATCH',
        field + '.property',
        `${label}: property must match exactly one structured observation for ${ref.evidenceId}. Submitted properties: ${JSON.stringify(properties)}.`
      )
  }
  if (outcome === 'likely-fail' && !evidence.length)
    issues.add(
      'MISSING_MEASUREMENT',
      path + '.evidence',
      'Case ' + caseId + ' requires measured evidence of the suspected failure.'
    )
  if (outcome === 'pass' || outcome === 'fail') {
    const missing = keys.filter(
      (key) => !evidence.some((ref) => ref?.key === key)
    )
    if (missing.length)
      issues.add(
        'MISSING_KEYS',
        path + '.evidence',
        `Case ${caseId} lacks required evidence: ${missing.join(', ')}.`
      )
  }
}

export function validateBrowserCases(
  obligation: VerificationObligation,
  conclusion: BrowserConclusion,
  probes: BrowserProbe[],
  issues: BrowserValidation
) {
  const spec = obligation.specification
  if (!spec) {
    if (conclusion.caseResults !== undefined)
      issues.add(
        'UNEXPECTED_CASES',
        'caseResults',
        'Case results require a structured specification.'
      )
    return
  }
  const results = conclusion.caseResults
  if (!Array.isArray(results))
    return issues.add(
      'MISSING_CASES',
      'caseResults',
      'Supply caseResults for ' +
        obligation.id +
        ': ' +
        spec.cases.map((item) => item.id).join(', ')
    )
  if (!Array.isArray(conclusion.observations))
    issues.add(
      'MISSING_OBSERVATIONS',
      'observations',
      'Supply structured observations for the cases.'
    )
  const pending = new Set(spec.cases.map((item) => item.id))
  for (const [index, result] of results.entries()) {
    const path = `caseResults[${index}]`
    if (!result) {
      issues.add('INVALID_CASE', path, 'Supply a case result.')
      continue
    }
    if (!pending.delete(result.caseId))
      issues.add(
        'INVALID_CASE',
        path + '.caseId',
        'Duplicate or unknown case ' + result.caseId
      )
    validateCase(result, spec.evidence, conclusion, probes, issues, path)
  }
  if (pending.size)
    issues.add(
      'MISSING_CASE',
      'caseResults',
      'Missing case results: ' + [...pending].join(', ')
    )
  if (
    pending.size ||
    results.length !== spec.cases.length ||
    results.some(
      (item) =>
        !item ||
        !['pass', 'fail', 'likely-fail', 'inconclusive'].includes(item.outcome)
    )
  )
    return
  const expected = caseOutcome(results.map((item) => item.outcome))
  if (expected !== conclusion.outcome)
    issues.add(
      'CASE_OUTCOME_MISMATCH',
      'outcome',
      `Conclusion outcome ${conclusion.outcome} disagrees with case results. Expected ${expected} from ` +
        results.map((item) => `${item.caseId}=${item.outcome}`).join(', ') +
        '.'
    )
}

export function assertBrowserCases(
  obligation: VerificationObligation,
  conclusion: BrowserConclusion,
  probes: BrowserProbe[]
) {
  const issues = new BrowserValidation()
  validateBrowserCases(obligation, conclusion, probes, issues)
  issues.assertValid()
}
