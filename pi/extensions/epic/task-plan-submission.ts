import { arr, obj } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { taskCheckIssues } from './task-check-policy.ts'
import { PlanValidationError, type PlanValidationIssue } from './plan-validation-error.ts'

const list = arr(text)
const required = arr(text, { minItems: 1 })
const task = obj({
  id: text,
  title: text,
  objective: text,
  files: obj({ context: list, expectedChanges: list }),
  implementation: required,
  acceptanceCriteria: required,
  verification: list,
  manualReviewSteps: required,
  risks: list,
  requiredChecks: list,
  deferredChecks: list,
  reason: text,
})
export interface TaskPlanContext {
  availableChecks: string[]
  finalAvailableChecks: string[]
  maxSubmissions: number
}
export function taskPlanContract(context: TaskPlanContext) {
  return contract({
    toolName: 'submit_task_plan',
    description:
      'Submit all ordered tasks with observable acceptance criteria, manual steps and executable check policies.',
    schema: obj({ tasks: arr(task, { minItems: 1 }) }),
    maxSubmissions: context.maxSubmissions,
    constrainedSampling: false,
    validate({ tasks }) {
      const issues: PlanValidationIssue[] = taskCheckIssues(
        tasks,
        context.availableChecks,
        context.finalAvailableChecks
      )
      const ids = new Set<string>()
      tasks.forEach(({ id, acceptanceCriteria, requiredChecks, deferredChecks }, i) => {
        function reject(field: string, message: string, example?: string[]) {
          issues.push({
            path: 'tasks[' + i + '].' + field,
            code: 'invalid_task',
            ...(example && { example }),
            message,
          })
        }
        if (ids.has(id)) reject('id', 'Duplicate task ID ' + id)
        ids.add(id)
        const criteria = new Map<string, number>()
        acceptanceCriteria.forEach((criterion, index) => {
          const key = criterion.trim()
          const first = criteria.get(key)
          if (first === undefined) criteria.set(key, index)
          else reject(`acceptanceCriteria[${index}]`, `Duplicate of acceptanceCriteria[${first}].`)
        })
        const required = new Set(requiredChecks)
        if (required.size !== requiredChecks.length)
          reject('requiredChecks', 'Task contains duplicate required checks.', [...required])
        if (new Set(deferredChecks).size !== deferredChecks.length)
          reject('deferredChecks', 'Task contains duplicate deferred checks.', [...new Set(deferredChecks)])
        if (deferredChecks.some((check) => required.has(check)))
          reject(
            'deferredChecks',
            'Task cannot require and defer the same check.'
          )
      })
      if (issues.length) throw new PlanValidationError(issues)
    },
  })
}
