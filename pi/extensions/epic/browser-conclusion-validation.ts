import { BrowserValidation } from './browser-validation.ts'
import {
  assembleConclusion,
  type BrowserJudgment,
} from './browser-measurements.ts'
import {
  validateBrowserCases,
  hasMeasurement,
} from './browser-case-evidence.ts'
import { validateViewportPass } from './viewport-bounds.ts'
import { validateConclusionObservations } from './browser-conclusion-review.ts'
import { suspectedFailureProblem } from './evidence-outcome.ts'
import type { VerificationObligation } from './verification-types.ts'
import type { BrowserProbe } from './browser-evidence-types.ts'

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function validateBrowserConclusion(
  judgment: BrowserJudgment,
  obligation: VerificationObligation,
  current: BrowserProbe[],
  cycleProbes: BrowserProbe[],
  identity: string
) {
  const issues = new BrowserValidation()
  const c = assembleConclusion(judgment, obligation, current, issues)
  if (c.obligationId !== obligation.id)
    issues.add(
      'WRONG_OBLIGATION',
      'obligationId',
      'Conclusion identifies a different obligation.'
    )
  if (!['pass', 'fail', 'likely-fail', 'inconclusive'].includes(c.outcome))
    issues.add(
      'INVALID_OUTCOME',
      'outcome',
      'Choose pass, fail, likely-fail or inconclusive.'
    )
  if (!nonEmpty(c.explanation))
    issues.add('MISSING_EXPLANATION', 'explanation', 'Explain the conclusion.')
  if (!Array.isArray(c.limitations) || c.limitations.some((v) => !nonEmpty(v)))
    issues.add(
      'INVALID_LIMITATIONS',
      'limitations',
      'Supply an array of nonempty limitations.'
    )
  if (
    c.evidenceIds.some((v) => !nonEmpty(v)) ||
    new Set(c.evidenceIds).size !== c.evidenceIds.length
  )
    issues.add(
      'INVALID_IDS',
      'evidenceIds',
      'Supply unique nonempty evidenceIds.'
    )
  if (!['observations', 'visual', 'motion'].includes(c.basis))
    issues.add(
      'INVALID_BASIS',
      'basis',
      'Choose observations, visual or motion.'
    )
  if (
    c.outcome === 'inconclusive'
      ? !['blocked', 'not_attempted', 'inconclusive'].includes(String(c.gap))
      : c.gap !== undefined
  )
    issues.add(
      'INVALID_GAP',
      'gap',
      'Only inconclusive conclusions require a blocked/not_attempted/inconclusive gap.'
    )
  const problem = suspectedFailureProblem(c.outcome, c.suspectedFailure)
  if (problem) issues.add('SUSPECTED_FAILURE', 'suspectedFailure', problem)
  const ids = new Set(c.evidenceIds)
  const available = new Set(
    current.flatMap((p) => [
      p.id,
      ...p.observations.map((o) => o.id),
      ...p.images.map((i) => i.id),
    ])
  )
  const invalid = c.evidenceIds.filter((id) => !available.has(id))
  if (invalid.length)
    issues.add(
      'INVALID_REFERENCE',
      'evidenceIds',
      `Invalid evidence reference (unknown, foreign or stale) in evidenceIds for ${c.obligationId}: ${invalid.join(', ')}. ` +
        (available.size
          ? `Cite only evidence from this invocation: ${[...available].join(', ')}.`
          : 'No current evidence. Run browser_verify for this obligation before citing evidence.')
    )
  const cited = current.filter(
    (p) =>
      ids.has(p.id) ||
      p.observations.some((o) => ids.has(o.id)) ||
      p.images.some((i) => ids.has(i.id))
  )
  if (cited.length > 1 && !nonEmpty(c.separateExecutions))
    issues.add(
      'SEPARATE_EXECUTIONS',
      'separateExecutions',
      'Explain separateExecutions: these probes ran on independent fresh pages.'
    )
  if (c.outcome !== 'inconclusive' && !c.evidenceIds.length)
    issues.add(
      'MISSING_EVIDENCE',
      'evidenceIds',
      'Pass/fail/likely-fail conclusions require recorded evidence.'
    )
  validateBrowserCases(obligation, c, current, issues)
  if (c.outcome === 'pass') {
    const caseCitations = new Set(
      c.caseResults?.flatMap((item) =>
        Array.isArray(item?.evidence)
          ? item.evidence.map((ref) => ref?.evidenceId)
          : []
      )
    )
    if (
      cycleProbes.some(
        (p) =>
          p.obligationId === obligation.id &&
          p.identity === identity &&
          p.runtimeErrors.length
      )
    )
      issues.add(
        'RUNTIME_ERROR',
        'outcome',
        'Application/runtime errors prevent a pass in this verification cycle; report the defect.'
      )
    if (
      cited.some(
        (p) =>
          p.probeErrors.length ||
          p.observations.some(
            (o) =>
              o.passed === false &&
              (!obligation.specification || caseCitations.has(o.id))
          )
      )
    )
      issues.add(
        'PROBE_ERROR',
        'evidenceIds',
        'Cited probe has errors or failed assertions; correct the probe or report fail/likely-fail/inconclusive.'
      )
  }
  if (c.outcome === 'pass' || c.outcome === 'likely-fail') {
    const meaningful = cited.some((probe) =>
      c.evidenceIds.some((id) => hasMeasurement(probe, id))
    )
    if (!meaningful)
      issues.add(
        'MISSING_MEASUREMENT',
        'evidenceIds',
        'A pass or likely-fail must cite measured observations or images; probe completion, fixtures, visibility, and inspect:true alone do not establish behavior.'
      )
  }
  if (
    c.outcome !== 'inconclusive' &&
    c.basis === 'visual' &&
    !cited.some((p) => p.images.some((i) => ids.has(i.id)))
  )
    issues.add(
      'MISSING_IMAGE',
      'evidenceIds',
      'Visual conclusions must cite captured image IDs.'
    )
  if (c.outcome !== 'inconclusive' && c.basis === 'motion') {
    const temporal = cited.some((p) => {
      const times = [
        ...p.images.filter((i) => ids.has(i.id)),
        ...p.observations.filter((o) => ids.has(o.id) && o.kind !== 'fixture'),
      ].map((v) => v.timestamp)
      return times.length >= 2 && Math.max(...times) > Math.min(...times)
    })
    if (!nonEmpty(c.temporalComparison) || !temporal)
      issues.add(
        'MISSING_MOTION',
        'temporalComparison',
        'Motion conclusions require temporalComparison and at least two timed observations/images from the same probe.'
      )
  }
  if (c.outcome === 'pass' && obligation.viewportBounds)
    validateViewportPass(obligation.viewportBounds, current, c, issues)
  validateConclusionObservations(c, cited, issues)
  issues.assertValid()
  return { c, cited, ids }
}
