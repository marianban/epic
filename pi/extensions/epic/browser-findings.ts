import {
  arr,
  compile,
  obj,
  opt,
  str,
  type Static,
} from '@earendil-works/pi-schema'
import type {
  BrowserCaseResult,
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'
import type { VerificationObligation } from './verification-types.ts'
import { BrowserValidation } from './browser-validation.ts'

const text = str({ pattern: '\\S' })
export const findingsSchema = arr(
  obj({
    ref: text,
    key: text,
    property: opt(text),
    value: text,
    target: opt(text),
    caseIds: opt(arr(text, { uniqueItems: true })),
  })
)
const findingsValidator = compile(findingsSchema)
export type FindingJudgment = Omit<
  BrowserConclusion,
  'evidenceIds' | 'observations' | 'caseResults'
> & {
  target?: string
  findings: Static<typeof findingsSchema>
  caseResults?: Omit<BrowserCaseResult, 'evidence'>[]
}

function findingSources(probes: BrowserProbe[]) {
  const sources = new Map<string, { probeId: string; caseId?: string }>()
  for (const probe of probes) {
    for (const image of probe.images)
      sources.set(image.id, { probeId: probe.id })
    for (const observation of probe.observations) {
      const step = probe.steps[observation.stepIndex]
      if (observation.kind !== 'fixture')
        sources.set(observation.id, {
          probeId: probe.id,
          caseId:
            step && 'measurement' in step
              ? step.measurement?.caseId
              : undefined,
        })
    }
  }
  return sources
}

/** The bridge receives resolved IDs. Only current runtime records can establish ownership. */
export function assembleFindings(
  input: FindingJudgment,
  obligation: VerificationObligation,
  probes: BrowserProbe[]
): BrowserConclusion {
  const issues = new BrowserValidation()
  const { findings, target, caseResults, ...judgment } = input
  if (
    !findingsValidator.check(findings) ||
    'evidenceIds' in input ||
    'observations' in input ||
    caseResults?.some((item) => 'evidence' in item)
  ) {
    issues.add(
      'INVALID_FINDINGS',
      'findings',
      'Supply findings with ref, key and value. Omit manual citation lists and case evidence.'
    )
    issues.assertValid()
  }
  const sources = findingSources(probes)
  const spec = obligation.specification
  const planned = spec?.cases.map((item) => item.id) ?? []
  const cases =
    caseResults ??
    (input.outcome === 'pass'
      ? spec?.cases.map(({ id }) => ({ caseId: id, outcome: input.outcome }))
      : undefined)
  const bindings = new Map<string, BrowserCaseResult['evidence']>()
  for (const id of planned) bindings.set(id, [])
  const observations: BrowserConclusion['observations'] = []
  const ids = new Set<string>()
  const seen = new Set<string>()
  for (const [index, finding] of findings.entries()) {
    const path = `findings[${index}]`
    const { ref, key, value } = finding
    const source = sources.get(ref)
    if (!source) {
      issues.add(
        'INVALID_REFERENCE',
        path + '.ref',
        'Use an image or non-fixture observation from this obligation and invocation.'
      )
      continue
    }
    const subject = finding.target ?? target
    const property = finding.property ?? key
    const sample = JSON.stringify([ref, key, subject])
    if (seen.has(sample))
      issues.add(
        'DUPLICATE_FINDING',
        path,
        'Submit each ref and key once per target. List all supported cases in caseIds.'
      )
    seen.add(sample)
    if (!subject?.trim()) {
      issues.add(
        'MISSING_TARGET',
        path + '.target',
        'Describe the target once at the top level or on this finding.'
      )
      continue
    }
    ids.add(ref)
    observations.push({
      target: subject,
      targetIdentity: subject,
      evidenceId: ref,
      property,
      value,
    })
    // Keep context and contrary samples visible without claiming case coverage.
    if (finding.caseIds?.length === 0) continue
    const caseIds =
      finding.caseIds ??
      (source.caseId ? [source.caseId] : planned.length === 1 ? planned : [])
    if (spec && !spec.evidence.includes(key))
      issues.add(
        'UNKNOWN_KEY',
        path + '.key',
        'Choose an approved key from ' + JSON.stringify(spec.evidence)
      )
    if (spec && !caseIds.length)
      issues.add(
        'MISSING_CASE',
        path + '.caseIds',
        'List the cases supported by this finding from ' +
          JSON.stringify(planned)
      )
    if (source.caseId && !caseIds.includes(source.caseId))
      issues.add(
        'INVALID_CASE',
        path + '.caseIds',
        'Measurement belongs to ' +
          source.caseId +
          '. Include that case when sharing the finding.'
      )
    for (const caseId of caseIds) {
      const evidence = bindings.get(caseId)
      if (!evidence) {
        issues.add(
          'INVALID_CASE',
          path + '.caseIds',
          spec
            ? 'Choose cases from ' + JSON.stringify(planned)
            : 'Omit caseIds without a specification.'
        )
        continue
      }
      evidence.push({
        key,
        property,
        evidenceId: ref,
        targetIdentity: subject,
        probeId: source.probeId,
      })
    }
  }
  issues.assertValid()
  return {
    ...judgment,
    observations,
    evidenceIds: [...ids],
    caseResults: cases?.map((item) => ({
      ...item,
      evidence: bindings.get(item.caseId) ?? [],
    })),
  }
}
