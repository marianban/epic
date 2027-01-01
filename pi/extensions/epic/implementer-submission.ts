import { schemaIssues } from './submission-contract.ts'
import { PlanValidationError } from './plan-validation-error.ts'
import type { SubmissionContract } from './submission-session.ts'
import { arr, compile, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { validateImplementerResult } from './implementer-result.ts'
import type { ImplementerResult } from './types.ts'

export const implementerToolName = 'submit_implementation'
export const implementerResultKind = 'implementation_submission'

const text = str({ pattern: '\\S' })
export function implementationContract(
  browserSmoke: boolean,
  reportableCommands: string[] | undefined
): SubmissionContract<ImplementerResult> {
  const schema = obj({
    summary: text,
    checks: arr(text),
    ...(reportableCommands?.length
      ? {
          suspectedFaultyProbe: opt(
            obj({
              obligationId: oneOf(reportableCommands),
              evidence: text,
            })
          ),
        }
      : {}),
    ...(browserSmoke
      ? {
          devServer: obj({
            command: text,
            args: arr(text),
            url: text,
            readySelector: text,
          }),
        }
      : {}),
  })
  const validator = compile(schema)
  return {
    toolName: implementerToolName,
    description:
      'Finish implementation or repair. Submit a summary and the checks run. Correct validation errors in this session. Call this tool alone as your final action.',
    schema,
    constrainedSampling: { type: 'json_schema', strict: 'prefer' },
    maxSubmissions: Infinity,
    validate(value) {
      if (!validator.check(value)) {
        const issues = schemaIssues(validator, value)
        for (const issue of issues) {
          if (browserSmoke && issue.path === 'devServer')
            issue.template = {
              command: '<project server command>',
              args: ['<argument>'],
              url: 'http://localhost:<port>/',
              readySelector: '<selector for the ready page>',
            }
          if (issue.path === 'checks') issue.template = ['<check actually run>']
          if (
            issue.path === 'suspectedFaultyProbe.obligationId' &&
            reportableCommands?.length
          )
            issue.template = reportableCommands[0]
        }
        const error = new PlanValidationError(issues)
        error.message = 'Invalid implementation submission: ' + error.message
        throw error
      }
      return validateImplementerResult(value, browserSmoke)
    },
    acknowledgement: () => ({ kind: implementerResultKind }),
  }
}
