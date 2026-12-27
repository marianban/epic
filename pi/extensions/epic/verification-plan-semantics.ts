import { executionIssues } from './verification-execution.ts'
import { safeSourcePath } from './source-path.ts'
import { isRepositoryRelativePath } from './review-paths.ts'
import { compilePlaywrightCode } from './browser-playwright.ts'
import type {
  ApprovedCriterion,
  VerificationMethod,
} from './verification-contract.ts'
import { syntaxIssue, type PlanValidationIssue } from './plan-validation-error.ts'

const fields: Record<VerificationMethod, string[]> = {
  automated: ['execution', 'steps'],
  static: ['execution'],
  agent_browser: ['steps', 'viewportBounds', 'specification'],
  source_review: ['question', 'pathHints'],
  human_only: ['reason'],
  project_changes: ['changeCheck', 'paths'],
}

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
      return [
        syntaxIssue(
          `${path}.code`, 'invalid_playwright', error.message,
          'an async Playwright function body',
          'Correct the JavaScript syntax in this step.'
        ),
      ]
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
        issues.push(
          ...browserStepSemanticIssues(
            step,
            stepPath,
            usable,
            scenarioVersion !== undefined
          )
        )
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
    if (obligation.execution !== undefined && usable(prefix + '.execution'))
      issues.push(
        ...executionIssues(
          obligation.execution,
          prefix + '.execution',
          scenarioVersion !== undefined
        )
      )
    const specification = obligation.specification
    if (isPlanObject(specification) && Array.isArray(specification.cases)) {
      const caseIds = new Set<string>()
      specification.cases.forEach((item, index) => {
        if (!isPlanObject(item) || typeof item.id !== 'string') return
        if (caseIds.has(item.id))
          add(prefix + '.specification.cases[' + index + '].id', 'duplicate_id', 'Expected a unique local case ID.')
        caseIds.add(item.id)
      })
    }
    if (obligation.method === 'agent_browser' && specification !== undefined) {
      for (const field of ['steps', 'viewportBounds'])
        if (obligation[field] !== undefined)
          add(prefix + '.' + field, 'mixed_execution', 'Choose specification or ' + field + '.')
    }
    if (!methodKnown) return
    const allowed = new Set([
      'id',
      'method',
      'criterionId',
      'expected',
      ...fields[obligation.method as VerificationMethod],
    ])
    for (const key of Object.keys(obligation))
      if (!allowed.has(key))
        add(
          prefix + '.' + key,
          'unexpected_field',
          'Remove this field for ' + obligation.method + '.'
        )
    if (obligation.method === 'source_review') {
      if (obligation.question === undefined)
        add(
          prefix + '.question',
          'required',
          'Describe the source relationship to trace.'
        )
      if (Array.isArray(obligation.pathHints))
        obligation.pathHints.forEach((file, i) => {
          if (!safeSourcePath(file))
            add(
              prefix + '.pathHints[' + i + ']',
              'invalid_path',
              'Expected a safe repository-relative source path.'
            )
        })
    }
    if (obligation.method === 'project_changes') {
      if (obligation.changeCheck === undefined)
        add(
          prefix + '.changeCheck',
          'missing_check',
          'Choose changed, unchanged, only or scope.'
        )
      if (obligation.changeCheck === 'scope') {
        if (obligation.paths !== undefined)
          add(
            prefix + '.paths',
            'unexpected_field',
            'Scope uses the full task diff, omit paths.'
          )
      } else if (obligation.paths === undefined)
        add(
          prefix + '.paths',
          'missing_paths',
          'Provide exact repository-relative paths.'
        )
      else if (Array.isArray(obligation.paths))
        obligation.paths.forEach((file, i) => {
          if (
            !isRepositoryRelativePath(file) ||
            file === '.pi' ||
            file.startsWith('.pi/') ||
            /[*?]/.test(file)
          )
            add(
              prefix + '.paths[' + i + ']',
              'invalid_path',
              'Expected a literal application path outside .pi/.'
            )
        })
    }
    if (
      obligation.method === 'automated' &&
      obligation.steps !== undefined &&
      obligation.execution !== undefined
    )
      add(
        prefix + '.execution',
        'mixed_execution',
        'Choose execution or browser steps.'
      )
    if (
      (obligation.method === 'static' ||
        (obligation.method === 'automated' &&
          obligation.steps === undefined)) &&
      obligation.execution === undefined
    )
      add(
        prefix + '.execution',
        'missing_execution',
        'Provide a typed execution for this check.'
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
