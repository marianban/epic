import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import type {
  AcceptanceEvidence,
  VerificationObligation,
} from './verification-types.ts'
import type { BrowserProbe, ProbeImage } from './browser-evidence-types.ts'
import { assertBrowserCases } from './browser-case-evidence.ts'

export async function caseProbeDigest(
  probes: BrowserProbe[],
  evidenceIds: string[],
  attachments: string[]
) {
  const digest = createHash('sha256').update(JSON.stringify(probes))
  for (const image of probes
    .flatMap((p) => p.images)
    .filter((i) => evidenceIds.includes(i.id))) {
    if (!attachments.includes(image.path))
      throw new Error('Missing cited image attachment ' + image.id)
    const imageDigest = createHash('sha256')
    for await (const chunk of createReadStream(image.path))
      imageDigest.update(chunk)
    digest.update(imageDigest.digest())
  }
  return digest.digest('hex')
}

/** Read the immutable probe and frame manifests after the attachment paths have been validated. */
export async function verifyCaseArtifacts(
  obligation: VerificationObligation,
  result: AcceptanceEvidence,
  expectedDigest: unknown
) {
  const c = result.conclusion
  if (!c) throw new Error('Missing structured browser conclusion.')
  if (
    c.obligationId !== result.obligationId ||
    c.outcome !== result.outcome ||
    !result.artifacts.length
  )
    throw new Error('Case results require a matching recorded conclusion.')
  const probes: BrowserProbe[] = []
  const attachments = result.attachments ?? []
  for (const file of attachments.filter((file) =>
    file.endsWith('-probe.json')
  )) {
    const probe: BrowserProbe = JSON.parse(await fs.readFile(file, 'utf8'))
    if (
      probe.artifact !== file ||
      probe.identity !== result.identity ||
      probe.attempt !== result.attempt ||
      probe.invocationId !== c.invocationId ||
      probe.obligationId !== obligation.id ||
      probe.criterionId !== obligation.criterionId
    )
      throw new Error('Case evidence references a foreign or stale probe.')
    probes.push(probe)
  }
  for (const file of attachments.filter((file) =>
    file.endsWith('-video-frames.json')
  )) {
    const frames: { probeId: string; videoPath: string; images: ProbeImage[] } =
      JSON.parse(await fs.readFile(file, 'utf8'))
    const probe = probes.find(
      (p) => p.id === frames.probeId && p.video?.path === frames.videoPath
    )
    if (
      !probe ||
      frames.images.some(
        (i) => i.videoFrame?.artifact !== file || !attachments.includes(i.path)
      )
    )
      throw new Error('Case evidence references foreign video frames.')
    probe.images.push(...frames.images)
  }
  assertBrowserCases(obligation, c, probes)
  if (
    (await caseProbeDigest(probes, c.evidenceIds, attachments)) !==
    expectedDigest
  )
    throw new Error(
      'Current probe records differ from the measurements bound to the case conclusion.'
    )
}
