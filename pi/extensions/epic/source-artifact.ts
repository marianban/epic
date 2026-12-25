import { isDeepStrictEqual } from 'node:util'
import { bindSourceRange } from './source-path.ts'
import type {
  AcceptanceEvidence,
  HumanReviewReport,
} from './verification-types.ts'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export function validateSourceArtifact(
  data: {
    identity?: string
    attempt?: number
    candidateRevision?: number
    entries?: AcceptanceEvidence[]
  },
  evidence: AcceptanceEvidence,
  candidate: { root: string; candidateRevision: number }
) {
  const { source, outcome, identity, attempt, obligationId } = evidence
  if (
    !source ||
    data.identity !== identity ||
    data.attempt !== attempt ||
    data.candidateRevision !== candidate.candidateRevision ||
    source.candidateRevision !== candidate.candidateRevision ||
    !['pass', 'fail', 'inconclusive'].includes(outcome) ||
    !Array.isArray(source.references) ||
    (outcome !== 'inconclusive' && !source.references.length) ||
    !isDeepStrictEqual(
      data.entries?.filter((e) => e.obligationId === obligationId),
      [{ ...evidence, artifacts: [] }]
    )
  )
    throw new Error('Invalid source review provenance.')
  for (const reference of source.references) {
    if (
      !isDeepStrictEqual(reference, bindSourceRange(candidate.root, reference))
    )
      throw new Error('Stale source reference: ' + reference.path)
  }
}

export async function assertCurrentSourceEvidence(
  report: HumanReviewReport,
  root: string,
  artifactRoot: string
) {
  for (const entry of report.criteria.flatMap((c) => c.evidence)) {
    if (entry.method !== 'source_review' || entry.outcome === 'inconclusive')
      continue
    const [file] = entry.artifacts
    const cycle = report.history.find(
      (c) => c.identity === entry.identity && c.attempt === entry.attempt
    )
    if (
      !cycle?.completed ||
      cycle.invalidated ||
      cycle.candidateRevision !== report.cycle?.candidateRevision ||
      entry.artifacts.length !== 1 ||
      dirname(file) !== artifactRoot ||
      !cycle.evidence.some((e) => isDeepStrictEqual(e, entry))
    )
      throw new Error('Stale source review. Revalidate the task.')
    validateSourceArtifact(JSON.parse(await readFile(file, 'utf8')), entry, {
      root,
      candidateRevision: cycle.candidateRevision,
    })
  }
}
