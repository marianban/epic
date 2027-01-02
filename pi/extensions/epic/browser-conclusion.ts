import { assembleFindings, type FindingJudgment } from './browser-findings.ts'
import { currentBrowserProbes, type BrowserJudgment } from './browser-measurements.ts'
import { caseProbeDigest } from './browser-case-artifacts.ts'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { validateBrowserConclusion } from './browser-conclusion-validation.ts'
import { browserProbeArtifacts } from './browser-evidence-types.ts'
import type {
  AcceptanceEvidence,
  VerificationObligation,
} from './verification-types.ts'
import type {
  BrowserProbe,
} from './browser-evidence-types.ts'

export async function concludeBrowserProbe(input: {
  conclusion: BrowserJudgment | FindingJudgment
  obligation: VerificationObligation
  probes: BrowserProbe[]
  invocationId: string
  identity: string
  attempt: number
  artifactRoot: string
  nowMs(): number
}): Promise<AcceptanceEvidence> {
  const current = currentBrowserProbes(input.probes, input.obligation, input)
  const judgment = 'findings' in input.conclusion
    ? assembleFindings(input.conclusion, input.obligation, current)
    : input.conclusion
  const { c, cited, ids } = validateBrowserConclusion(
    judgment, input.obligation, current, input.probes, input.identity
  )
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
