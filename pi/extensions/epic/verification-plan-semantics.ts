import { shellSyntaxError, shellSyntaxTimeoutMs } from './shell-syntax.ts'
import { listsGitChanges } from './project-changes.ts'
import { isRepositoryRelativePath } from './review-paths.ts'
import { compilePlaywrightCode } from './browser-playwright.ts'
import { regexSyntaxError } from './command-syntax.ts'
import type { ApprovedCriterion } from './verification-contract.ts'
import type { PlanValidationIssue } from './plan-validation-error.ts'

type FieldUsable = (path: string) => boolean

function isPlanObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function browserStepSemanticIssues(
  value: unknown,
  path: string,
  usable: FieldUsable,
  checkSyntax: boolean
): PlanValidationIssue[] {
  if (
    checkSyntax &&
    isPlanObject(value) &&
    value.action === 'playwright' &&
    usable(`${path}.code`) &&
    typeof value.code === 'string'
  ) {
    try {
      compilePlaywrightCode(value.code)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return [{ path: `${path}.code`, code: 'invalid_playwright', message: error.message }]
    }
  }
  if (
    isPlanObject(value) &&
    value.action === 'capture' &&
    usable(`${path}.count`) &&
    usable(`${path}.intervalMs`) &&
    typeof value.count === 'number' &&
    value.count > 1 &&
    value.intervalMs === 0
  )
    return [
      {
        path: `${path}.intervalMs`,
        code: 'invalid_interval',
        message: 'expected a positive interval for sequences',
      },
    ]
  return []
}

/** Run each independent rule only when its prerequisite fields are usable. */
export function planSemanticIssues(
  value: unknown,
  criteria: ApprovedCriterion[],
  criterionVersion: number,
  scenarioVersion: number | undefined,
  usable: FieldUsable
): PlanValidationIssue[] {
  const issues: PlanValidationIssue[] = []
  const add = (path: string, code: string, message: string) => {
    issues.push({ path, code, message })
  }
  if (!isPlanObject(value)) return issues
  if (usable('criterionVersion') && value.criterionVersion !== criterionVersion)
    add(
      'criterionVersion',
      'changed_criteria',
      `expected frozen criterion version ${criterionVersion}; received ${value.criterionVersion}`
    )
  if (
    usable('criteria') &&
    JSON.stringify(value.criteria) !== JSON.stringify(criteria)
  )
    add(
      'criteria',
      'changed_criteria',
      `expected unchanged frozen criteria ${JSON.stringify(criteria)}; received ${JSON.stringify(value.criteria)}`
    )
  if (
    scenarioVersion !== undefined &&
    usable('version') &&
    value.version !== scenarioVersion
  )
    add(
      'version',
      'unexpected_version',
      `expected scenario version ${scenarioVersion}; received ${value.version}`
    )
  if (!Array.isArray(value.obligations)) return issues
  const ids = new Set<string>()
  const covered = new Set<string>()
  let coverageKnown = true
  value.obligations.forEach((obligation: unknown, index) => {
    const prefix = `obligations[${index}]`
    if (!isPlanObject(obligation)) {
      coverageKnown = false
      return
    }
    if (usable(`${prefix}.id`) && typeof obligation.id === 'string') {
      if (ids.has(obligation.id))
        add(`${prefix}.id`, 'duplicate_id', 'expected a unique obligation ID')
      ids.add(obligation.id)
    }
    if (
      usable(`${prefix}.criterionId`) &&
      typeof obligation.criterionId === 'string'
    ) {
      if (
        !criteria.some((criterion) => criterion.id === obligation.criterionId)
      )
        add(
          `${prefix}.criterionId`,
          'unknown_criterion',
          'expected an approved criterion ID'
        )
      covered.add(obligation.criterionId)
    } else coverageKnown = false
    const methodKnown = usable(`${prefix}.method`)
    if (Array.isArray(obligation.steps)) {
      const actions: unknown[] = []
      obligation.steps.forEach((step: unknown, stepIndex: number) => {
        const stepPath = `${prefix}.steps[${stepIndex}]`
        issues.push(...browserStepSemanticIssues(step, stepPath, usable, scenarioVersion !== undefined))
        actions.push(
          isPlanObject(step) && usable(`${stepPath}.action`)
            ? step.action
            : undefined
        )
      })
      if (
        methodKnown &&
        obligation.method !== 'agent_browser' &&
        actions.length > 0 &&
        actions.every((action) => typeof action === 'string') &&
        !actions.some(
          (action) =>
            action === 'text' || action === 'visible' || action === 'inspect'
        )
      )
        add(
          `${prefix}.steps`,
          'missing_assertion',
          'expected an observation/assertion (text, visible, or inspect)'
        )
    }
    if (obligation.command !== undefined && obligation.commandProtocol !== 'verdict-v1')
      add(`${prefix}.commandProtocol`, 'invalid_command_protocol', 'Incompatible acceptance command. Expected commandProtocol verdict-v1.')
    if (scenarioVersion !== undefined && typeof obligation.command === 'string') {
      const shellError = shellSyntaxError(obligation.command, shellSyntaxTimeoutMs)
      if (shellError) add(`${prefix}.command`, 'invalid_shell_syntax', shellError)
      else {
        const error = regexSyntaxError(obligation.command)
        if (error) add(`${prefix}.command`, 'invalid_regex', error)
      }
    }
    if (typeof obligation.command === 'string' && listsGitChanges(obligation.command, true))
      add(prefix + '.command', 'git_change_command', 'Use method project_changes instead of parsing Git changes.')
    if (!methodKnown) return
    if (obligation.method === 'project_changes') {
      for (const key of ['command', 'commandProtocol', 'steps', 'reason'])
        if (obligation[key] !== undefined)
          add(prefix + '.' + key, 'unexpected_field', 'Remove this field for project_changes.')
      if (obligation.changeCheck === undefined)
        add(prefix + '.changeCheck', 'missing_check', 'Choose changed, unchanged, only or scope.')
      if (obligation.changeCheck === 'scope') {
        if (obligation.paths !== undefined)
          add(prefix + '.paths', 'unexpected_field', 'Scope uses the full task diff, omit paths.')
      } else if (obligation.paths === undefined)
        add(prefix + '.paths', 'missing_paths', 'Provide exact repository-relative paths.')
      else if (Array.isArray(obligation.paths))
        obligation.paths.forEach((file, i) => {
          if (!isRepositoryRelativePath(file) || file === '.pi' || file.startsWith('.pi/') || /[*?]/.test(file))
            add(prefix + '.paths[' + i + ']', 'invalid_path', 'Expected a literal application path outside .pi/.')
        })
    } else if (obligation.changeCheck !== undefined || obligation.paths !== undefined)
      add(prefix, 'unexpected_field', 'changeCheck and paths require method project_changes.')
    if (
      obligation.method === 'automated' &&
      obligation.command === undefined &&
      obligation.steps === undefined
    )
      add(
        prefix,
        'missing_execution',
        'expected a command or browser scenario for an automated obligation'
      )
    if (obligation.method === 'static' && obligation.command === undefined)
      add(
        `${prefix}.command`,
        'missing_execution',
        'expected a command for independently executed static evidence'
      )
    if (
      obligation.method === 'human_only' &&
      usable(`${prefix}.reason`) &&
      (obligation.reason === undefined ||
        (typeof obligation.reason === 'string' && !obligation.reason.trim()))
    )
      add(`${prefix}.reason`, 'invalid_string', 'expected a non-empty reason')
  })
  // An invalid/missing reference might cover a criterion after correction.
  if (coverageKnown)
    for (const criterion of criteria)
      if (!covered.has(criterion.id))
        add(
          'obligations',
          'omitted_criterion',
          `expected coverage of omitted approved criterion ${criterion.id}`
        )
  return issues
}
