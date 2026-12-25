import { executionIssues, executionText } from './verification-execution.ts'
import { validateVerificationPlan } from './verification-plan.ts'
import { safeSourcePath } from './source-path.ts'
import type { VerificationCycle } from './verification-types.ts'

// Historical evidence is bound to the old revision. Only consult live files
// when collecting a review or accepting the current report.
export function validateCycleChecks(cycle: VerificationCycle) {
  const plan = cycle.plan
  if (plan) {
    // Human passes can remove the last executable obligation for a criterion.
    const criteria = plan.criteria.filter((c) =>
      plan.obligations.some((o) => o.criterionId === c.id)
    )
    validateVerificationPlan(
      { ...plan, criteria },
      criteria,
      plan.criterionVersion
    )
  }
  if (
    cycle.commandCorrections !== undefined &&
    !Array.isArray(cycle.commandCorrections)
  )
    throw new Error('Invalid persisted command corrections.')
  const seen = new Set<string>()
  for (const entry of cycle.commandCorrections ?? []) {
    const original = plan?.obligations.find(
      (o) => o.id === entry?.obligationId
    )?.execution
    if (
      !original ||
      seen.has(entry.obligationId) ||
      (entry.disputed !== undefined && entry.disputed !== true) ||
      typeof entry.diagnostic !== 'string' ||
      !entry.diagnostic.trim() ||
      Object.keys(entry).some(
        (k) => !['obligationId', 'diagnostic', 'execution', 'disputed'].includes(k)
      ) ||
      (entry.execution !== undefined &&
        (executionIssues(entry.execution, 'execution', true).length ||
          entry.execution.kind !== original.kind ||
          executionText(entry.execution).trim() ===
            executionText(original).trim()))
    )
      throw new Error('Invalid persisted verification command correction.')
    seen.add(entry.obligationId)
  }
  for (const evidence of cycle.evidence) {
    const { source, method, outcome } = evidence
    if (!source && (method !== 'source_review' || outcome === 'inconclusive'))
      continue
    const obligation = plan?.obligations.find(
      (o) => o.id === evidence.obligationId
    )
    if (
      !source ||
      method !== 'source_review' ||
      obligation?.method !== method ||
      evidence.criterionId !== obligation.criterionId ||
      evidence.expected !== obligation.expected ||
      evidence.artifacts.length !== 1 ||
      !evidence.actual.trim() ||
      !source.explanation.trim() ||
      source.candidateRevision !== cycle.candidateRevision ||
      !Array.isArray(source.references) ||
      !['pass', 'fail', 'inconclusive'].includes(outcome) ||
      (outcome !== 'inconclusive' && !source.references.length) ||
      source.references.some(
        (r) =>
          !safeSourcePath(r.path) ||
          !safeSourcePath(r.resolvedPath) ||
          !Number.isSafeInteger(r.startLine) ||
          r.startLine < 1 ||
          !Number.isSafeInteger(r.endLine) ||
          r.endLine < r.startLine ||
          !/^[a-f0-9]{64}$/.test(r.digest)
      )
    )
      throw new Error('Invalid persisted source evidence.')
  }
}
