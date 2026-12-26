import type { ReviewResult } from './types.ts'
import type { AcceptanceEvidence } from './verification-types.ts'

// A location alone cannot identify a defect. Only coalesce a new finding
// repeating a cited contradiction. Existing registry IDs must be reconciled.
export function independentFindings(
  result: ReviewResult,
  evidence: AcceptanceEvidence[]
): ReviewResult {
  const failures = evidence.filter((e) => e.source && e.outcome === 'fail')
  if (!failures.length) return result
  const findings = result.findings.filter((f) => {
    if (
      !f.id.startsWith('new:') ||
      result.reconciliation.some((r) => r.canonicalId === f.id)
    )
      return true
    return !failures.some((e) => {
      const explanation = e.source?.explanation
      return (
        (f.message === explanation || f.failureScenario === explanation) &&
        e.source?.references.some((r) => f.affectedPaths.includes(r.path))
      )
    })
  })
  if (findings.length === result.findings.length) return result
  return {
    ...result,
    findings,
    ...(result.repairGroups && {
      repairGroups: result.repairGroups.map(group => ({
        ...group,
        ids: group.ids.filter(id => !id.startsWith('review:') || findings.some(f => 'review:' + f.id === id)),
      })).filter(group => group.ids.length > 1),
    }),
    passed: findings.every((f) => f.severity === 'suggestion'),
  }
}
