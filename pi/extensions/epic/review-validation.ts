import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
import type { ReviewResult } from './types.ts'
import { isRepositoryRelativePath, isSafeRepairPath } from './review-paths.ts'

const REVIEW_STATUSES = new Set([
  'met',
  'partially_met',
  'not_met',
  'manual_review_pending',
])

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function repositoryPaths(
  value: unknown,
  allowEmpty: boolean
): value is string[] {
  return (
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.every(isRepositoryRelativePath)
  )
}

export function validateReviewResult(value: unknown): ReviewResult {
  const issues: PlanValidationIssue[] = []
  const result = inspectReviewResult(value, issues)
  if (issues.length) throw new PlanValidationError(issues)
  return result
}

export function inspectReviewResult(
  value: unknown,
  issues: PlanValidationIssue[]
): ReviewResult {
  const result = record(value)
  if (
    !result ||
    typeof result.passed !== 'boolean' ||
    typeof result.summary !== 'string' ||
    !Array.isArray(result.findings) ||
    !Array.isArray(result.reconciliation) ||
    !Array.isArray(result.acceptanceCriteria)
  ) {
    throw new Error('Reviewer returned invalid repair feedback.')
  }

  for (const value of result.acceptanceCriteria) {
    const criterion = record(value)
    if (
      !criterion ||
      typeof criterion.criterion !== 'string' ||
      typeof criterion.status !== 'string' ||
      !REVIEW_STATUSES.has(criterion.status) ||
      typeof criterion.evidence !== 'string'
    ) {
      throw new Error(
        'Reviewer returned invalid acceptance-criterion feedback.'
      )
    }
  }

  const reconciledIds = new Set<string>()
  for (const [index, value] of result.reconciliation.entries()) {
    const entry = record(value)
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim())
      throw new Error(
        `Provide a non-empty reconciliation[${index}].id from the open findings.`
      )
    const { id, disposition, reason, evidence, canonicalId } = entry
    const path = `reconciliation[${index}]`
    if (reconciledIds.has(id))
      issues.push({
        path: path + '.id',
        code: 'duplicate_disposition',
        expected: 'one disposition per open ID',
        message: `Duplicate reconciliation ID ${id}. Keep exactly one disposition for this ID.`,
        correction: 'Remove the repeated entry.',
      })
    if (
      !['open', 'resolved', 'superseded', 'not_assessed'].includes(
        String(disposition)
      )
    )
      throw new Error(
        `Set disposition for ${id} to open, resolved, superseded or not_assessed.`
      )
    if (typeof reason !== 'string' || !reason.trim())
      throw new Error(`Provide a non-empty reason for disposition of ${id}.`)
    if (
      disposition === 'resolved' &&
      (typeof evidence !== 'string' || !evidence.trim())
    )
      issues.push({
        path: path + '.evidence',
        code: 'missing_evidence',
        message: `Provide evidence of resolution for ${id} in reconciliation[${index}].evidence.`,
      })
    if (disposition === 'superseded') {
      if (typeof canonicalId !== 'string' || !canonicalId.trim())
        issues.push({
          path: path + '.canonicalId',
          code: 'missing_canonical',
          message: `Provide canonicalId for superseded finding ${id}.`,
        })
    } else if (canonicalId !== undefined)
      issues.push({
        path: path + '.canonicalId',
        code: 'unexpected_canonical',
        message: `Remove canonicalId from ${id}. Only superseded findings require it.`,
      })
    reconciledIds.add(id)
  }

  for (const [index, value] of result.findings.entries()) {
    const finding = record(value)
    if (
      !finding ||
      typeof finding.id !== 'string' ||
      !finding.id.trim() ||
      !['blocker', 'major', 'minor', 'suggestion'].includes(
        String(finding.severity)
      ) ||
      !['category', 'message', 'failureScenario', 'requiredFix'].every(
        (k) => typeof finding[k] === 'string' && (finding[k] as string).trim()
      )
    )
      throw new Error('Reviewer returned invalid or unsafe repair feedback.')
    const path = `findings[${index}]`
    const unsafe = (field: string, expected: string) =>
      issues.push({
        path: path + '.' + field,
        code: 'unsafe_path',
        expected,
        message:
          'Reviewer returned invalid or unsafe repair feedback. ' + expected,
        correction: 'Use safe repository-relative application paths.',
      })
    if (!repositoryPaths(finding.affectedPaths, false))
      unsafe('affectedPaths', 'List at least one affected repository path.')
    if (
      !Array.isArray(finding.repairPaths) ||
      !finding.repairPaths.length ||
      !finding.repairPaths.every(isSafeRepairPath)
    )
      unsafe('repairPaths', 'List at least one safe repair path.')
    if (
      finding.file !== undefined &&
      (!isRepositoryRelativePath(finding.file) ||
        !Array.isArray(finding.affectedPaths) ||
        !finding.affectedPaths.includes(finding.file))
    )
      unsafe('file', 'Include the file in affectedPaths.')
  }

  const actionable = result.findings.some(
    (f) => (f as { severity: string }).severity !== 'suggestion'
  )
  if (result.passed === actionable)
    issues.push({
      path: 'passed',
      code: 'verdict',
      template: !actionable,
      expected: String(!actionable),
      message: actionable
        ? 'Reviewer passed semantic review with actionable findings.'
        : 'Reviewer failed semantic review without an actionable repair.',
      correction:
        'Set passed to true exactly when no actionable findings remain.',
    })

  return value as ReviewResult
}
