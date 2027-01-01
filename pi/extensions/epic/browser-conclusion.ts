import { caseProbeDigest } from './browser-case-artifacts.ts'
import { assertBrowserCases, hasMeasurement } from './browser-case-evidence.ts'
import { assertViewportPass } from './viewport-bounds.ts'
import { assertConclusionObservations } from './browser-conclusion-review.ts'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { assertSuspectedFailure } from './evidence-outcome.ts'
import { browserProbeArtifacts } from './browser-evidence-types.ts'
import type {
  AcceptanceEvidence,
  VerificationObligation,
} from './verification-types.ts'
import type {
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export async function concludeBrowserProbe(input: {
  conclusion: BrowserConclusion
  obligation: VerificationObligation
  probes: BrowserProbe[]
  invocationId: string
  identity: string
  attempt: number
  artifactRoot: string
  nowMs(): number
}): Promise<AcceptanceEvidence> {
  const c = input.conclusion
  if (c.obligationId !== input.obligation.id)
    throw new Error('Conclusion identifies a different obligation.')
  if (
    !['pass', 'fail', 'likely-fail', 'inconclusive'].includes(c.outcome) ||
    !nonEmpty(c.explanation) ||
    !Array.isArray(c.limitations) ||
    c.limitations.some((v) => !nonEmpty(v)) ||
    !Array.isArray(c.evidenceIds) ||
    c.evidenceIds.some((v) => !nonEmpty(v)) ||
    new Set(c.evidenceIds).size !== c.evidenceIds.length ||
    !['observations', 'visual', 'motion'].includes(c.basis)
  )
    throw new Error(
      'Conclusion requires an outcome, explanation, limitations array, unique evidenceIds, and observations/visual/motion basis.'
    )
  if (
    c.outcome === 'inconclusive'
      ? !['blocked', 'not_attempted', 'inconclusive'].includes(String(c.gap))
      : c.gap !== undefined
  )
    throw new Error(
      'Only inconclusive conclusions require a blocked/not_attempted/inconclusive gap.'
    )
  assertSuspectedFailure(c.outcome, c.suspectedFailure)
  const current = input.probes.filter(
    (p) =>
      p.obligationId === input.obligation.id &&
      p.criterionId === input.obligation.criterionId &&
      p.invocationId === input.invocationId &&
      p.identity === input.identity &&
      p.attempt === input.attempt
  )
  const ids = new Set(c.evidenceIds)
  const available = new Set(
    current.flatMap((p) => [
      p.id,
      ...p.observations.map((o) => o.id),
      ...p.images.map((i) => i.id),
    ])
  )
  const invalid = c.evidenceIds.filter(id => !available.has(id))
  if (invalid.length)
    throw new Error(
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
    throw new Error(
      'Explain separateExecutions: these probes ran on independent fresh pages.'
    )
  if (c.outcome !== 'inconclusive' && !c.evidenceIds.length)
    throw new Error('Pass/fail/likely-fail conclusions require recorded evidence.')
  assertBrowserCases(input.obligation, c, current)
  if (c.outcome === 'pass') {
    const caseCitations = new Set(c.caseResults?.flatMap(item => item.evidence.map(ref => ref.evidenceId)))
    if (
      input.probes.some(
        (p) =>
          p.obligationId === input.obligation.id &&
          p.identity === input.identity &&
          p.runtimeErrors.length
      )
    )
      throw new Error(
        'Application/runtime errors prevent a pass in this verification cycle; report the defect.'
      )
    if (
      cited.some(
        (p) =>
          p.probeErrors.length || p.observations.some((o) => o.passed === false &&
            (!input.obligation.specification || caseCitations.has(o.id)))
      )
    )
      throw new Error(
        'Cited probe has errors or failed assertions; correct the probe or report fail/likely-fail/inconclusive.'
      )
  }
  if (c.outcome === 'pass' || c.outcome === 'likely-fail') {
    const meaningful = cited.some(probe => c.evidenceIds.some(id => hasMeasurement(probe, id)))
    if (!meaningful)
      throw new Error(
        'A pass or likely-fail must cite measured observations or images; probe completion, fixtures, visibility, and inspect:true alone do not establish behavior.'
      )
  }
  if (
    c.outcome !== 'inconclusive' &&
    c.basis === 'visual' &&
    !cited.some((p) => p.images.some((i) => ids.has(i.id)))
  )
    throw new Error('Visual conclusions must cite captured image IDs.')
  if (c.outcome !== 'inconclusive' && c.basis === 'motion') {
    const temporal = cited.some((p) => {
      const times = [
        ...p.images.filter((i) => ids.has(i.id)),
        ...p.observations.filter((o) => ids.has(o.id) && o.kind !== 'fixture'),
      ].map((v) => v.timestamp)
      return times.length >= 2 && Math.max(...times) > Math.min(...times)
    })
    if (!nonEmpty(c.temporalComparison) || !temporal)
      throw new Error(
        'Motion conclusions require temporalComparison and at least two timed observations/images from the same probe.'
      )
  }
  if (c.outcome === 'pass' && input.obligation.viewportBounds)
    assertViewportPass(input.obligation.viewportBounds, current, c)
  assertConclusionObservations(c, cited)
  const conclusion = {
    ...c,
    id: randomUUID(),
    invocationId: input.invocationId,
    timestamp: input.nowMs(),
  }
  const artifact = path.join(
    input.artifactRoot,
    `${conclusion.id}-conclusion.json`
  )
  const attachments = cited.flatMap(browserProbeArtifacts)
  const result: AcceptanceEvidence = {
    obligationId: input.obligation.id,
    criterionId: input.obligation.criterionId,
    expected: input.obligation.expected,
    actual: c.explanation,
    outcome: c.outcome,
    ...(c.suspectedFailure ? { suspectedFailure: c.suspectedFailure } : {}),
    ...(c.gap ? { gap: c.gap } : {}),
    method: 'agent_browser',
    artifacts: [artifact],
    attachments,
    identity: input.identity,
    attempt: input.attempt,
    conclusion,
    reproduction: JSON.stringify(
      cited.map((p) => {
        const videoOffsetsMs = p.images.flatMap(i => i.videoFrame && ids.has(i.id) ? [i.videoFrame.offsetMs] : [])
        return { probeId: p.id, steps: p.steps, ...(videoOffsetsMs.length ? { videoOffsetsMs } : {}) }
      })
    ),
  }
  // The conclusion and all referenced runtime records remain immutable on disk.
  const record = input.obligation.specification ? { ...result, specification: input.obligation.specification, probeDigest: await caseProbeDigest(cited, c.evidenceIds, attachments) } : result
  await fs.writeFile(artifact, JSON.stringify(record, null, 2), { flag: 'wx' })
  return result
}
