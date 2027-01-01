import type { PlanValidationIssue } from './plan-validation-error.ts'
import type { ReviewResult } from './types.ts'
import type { FindingReviewContext } from './verification-types.ts'

export function collectRepairGroupIssues(
  result: ReviewResult,
  context: FindingReviewContext,
  issues: PlanValidationIssue[]
) {
  const eligible = new Set(context.repairCandidates)
  for (const finding of result.findings)
    if (finding.severity !== 'suggestion') eligible.add('review:' + finding.id)
  const used = new Set<string>()
  for (const [index, group] of (result.repairGroups ?? []).entries()) {
    const path = `repairGroups[${index}]`
    if (!Array.isArray(group.ids) || group.ids.length < 2)
      issues.push({
        path: path + '.ids',
        code: 'group_size',
        message: `${path}.ids requires at least two distinct current actionable IDs. Omit single-item groups.`,
      })
    for (const field of ['rationale', 'constraints'] as const)
      if (typeof group[field] !== 'string' || !group[field].trim())
        issues.push({
          path: path + '.' + field,
          code: 'group_detail',
          message: `Provide non-empty ${path}.${field}.`,
        })
    if (!Array.isArray(group.ids)) continue
    for (const [i, id] of group.ids.entries()) {
      if (!eligible.delete(id)) {
        const repeated = used.has(id)
        const prefixed = 'review:' + id
        issues.push({
          path: `${path}.ids[${i}]`,
          code: repeated ? 'duplicate_repair_id' : 'invalid_repair_id',
          expected: JSON.stringify([...eligible]),
          ...(eligible.has(prefixed) && !group.ids.includes(prefixed) && { template: prefixed }),
          correction: 'Choose an unused actionable ID or omit the group.',
          message: repeated
            ? `${path}.ids repeats ${id}. Use each ID once across all repair groups.`
            : `${path}.ids contains invalid ID ${id}. Choose distinct current actionable IDs from ${JSON.stringify([...eligible])} or omit the group.`,
        })
      } else used.add(id)
    }
  }
}
