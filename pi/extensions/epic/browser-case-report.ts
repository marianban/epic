import { caseObservations } from './browser-case-evidence.ts'
import { inspectedCase } from './browser-case-review.ts'
import type {
  AcceptanceEvidence,
  VerificationCycle,
} from './verification-types.ts'

export function caseReportLines(
  cycle: VerificationCycle | undefined,
  evidence: AcceptanceEvidence
) {
  const specification = cycle?.plan?.obligations.find(
    (o) => o.id === evidence.obligationId
  )?.specification
  if (!cycle || !specification || evidence.method !== 'agent_browser') return []
  return specification.cases.flatMap((item) => {
    const result = evidence.conclusion?.caseResults?.find(
      (c) => c.caseId === item.id
    )
    const inspection = inspectedCase(cycle, evidence, item.id)
    const status =
      inspection?.status === 'supported' ? result?.outcome : 'inconclusive'
    const missing = specification.evidence.filter(
      (key) => !result?.evidence.some((ref) => ref.key === key)
    )
    return [
      `    - Case ${item.id} (${item.input}) — ${status ?? 'inconclusive'}. Expected: ${evidence.expected}`,
      ...(result?.evidence.map((ref) => {
        const observation = caseObservations(evidence.conclusion?.observations ?? [], ref).find(
          (o) => o.property === ref.property
        )
        return `      - ${ref.key}: ${observation?.targetIdentity}, ${ref.property} = ${observation?.value} (probe ${ref.probeId}, evidence ${ref.evidenceId}).`
      }) ?? []),
      ...(result?.suspectedFailure
        ? [
            '      - Suspected failure: ' +
              result.suspectedFailure.contradiction,
            '      - Uncertainty: ' + result.suspectedFailure.uncertainty,
            '      - Confirmation check: ' +
              result.suspectedFailure.confirmationCheck,
          ]
        : []),
      ...(missing.length
        ? ['      - Missing evidence: ' + missing.join(', ')]
        : []),
      ...(result?.gap ? ['      - Gap: ' + result.gap] : []),
      '      - Independent review: ' +
        (inspection
          ? inspection.status + ' — ' + inspection.reasoning
          : 'missing inspection'),
    ]
  })
}
