import { stableCheckNamesForVerification } from './checks.ts'
import type { EpicTask } from './types.ts'

export interface TaskCheckPolicyValidation {
  valid: boolean
  errors: string[]
}

function formatAvailable(checks: ReadonlySet<string>): string {
  const names = [...checks].sort()
  return names.length ? names.join(', ') : '(none)'
}

function providedChecks(task: EpicTask): Set<string> {
  return new Set(task.verification.flatMap(stableCheckNamesForVerification))
}

export function validateTaskCheckPolicies(
  tasks: readonly EpicTask[],
  initiallyAvailable: readonly string[],
  finallyAvailableInitially: readonly string[] = initiallyAvailable
): TaskCheckPolicyValidation {
  const errors = taskCheckIssues(
    tasks,
    initiallyAvailable,
    finallyAvailableInitially
  ).map((issue) => issue.message)
  return { valid: errors.length === 0, errors }
}

export function taskCheckIssues(
  tasks: readonly EpicTask[],
  initiallyAvailable: readonly string[],
  finallyAvailableInitially: readonly string[]
) {
  const available = new Set(initiallyAvailable)
  const provided = tasks.map(providedChecks)
  const finallyAvailable = new Set(finallyAvailableInitially)
  for (const checks of provided)
    for (const check of checks) finallyAvailable.add(check)

  const issues: { path: string; code: string; message: string }[] = []
  function reject(path: string, message: string) {
    issues.push({ path, message, code: 'unavailable_check' })
  }
  tasks.forEach((task, index) => {
    for (const check of provided[index] ?? []) available.add(check)
    for (const [i, check] of task.requiredChecks.entries()) {
      if (available.has(check)) continue
      reject(
        `tasks[${index}].requiredChecks[${i}]`,
        `Task ${task.id} requires ${check}, but no executable command provides it by this task. ` +
          `Manual review steps do not define automated checks. Available checks: ${formatAvailable(available)}.`
      )
    }
    for (const [i, check] of task.deferredChecks.entries()) {
      if (check === 'browser-smoke') {
        reject(
          `tasks[${index}].deferredChecks[${i}]`,
          `Task ${task.id} defers browser-smoke, but browser smoke must run on the task that introduces browser-observable behavior.`
        )
        continue
      }
      if (finallyAvailable.has(check)) continue
      reject(
        `tasks[${index}].deferredChecks[${i}]`,
        `Task ${task.id} defers ${check}, but no executable command provides it anywhere in the task plan. ` +
          'Manual review steps do not define automated checks.'
      )
    }
  })
  return issues
}
