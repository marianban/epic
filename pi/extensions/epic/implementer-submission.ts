import type { SubmissionContract } from './submission-session.ts'
import { arr, compile, obj, str } from '@earendil-works/pi-schema'
import { validateImplementerResult } from './implementer-result.ts'
import type { ImplementerResult } from './types.ts'

export const implementerToolName = 'submit_implementation'
export const implementerResultKind = 'implementation_submission'

const text = str({ pattern: '\\S' })
const fields = { summary: text, checks: arr(text) }
const standard = obj(fields)
const browser = obj({
  ...fields,
  devServer: obj({
    command: text,
    args: arr(text),
    url: text,
    readySelector: text,
  }),
})
const standardValidator = compile(standard)
const browserValidator = compile(browser)

export function implementationSchema(browserSmoke: boolean) {
  return browserSmoke ? browser : standard
}

export function validateSubmission(
  value: unknown,
  browserSmoke: boolean
): ImplementerResult {
  const validator = browserSmoke ? browserValidator : standardValidator
  if (!validator.check(value))
    throw new Error(
      `Invalid implementation submission: ${JSON.stringify(validator.errors(value))}`
    )
  return validateImplementerResult(value, browserSmoke)
}

export function implementationContract(
  browserSmoke: boolean
): SubmissionContract<ImplementerResult> {
  return {
    toolName: implementerToolName,
    description:
      'Finish implementation or repair. Submit a summary and the checks run. Correct validation errors in this session. Call this tool alone as your final action.',
    schema: implementationSchema(browserSmoke),
    constrainedSampling: { type: 'json_schema', strict: 'prefer' },
    maxSubmissions: Infinity,
    validate: (value) => validateSubmission(value, browserSmoke),
    acknowledgement: () => ({ kind: implementerResultKind }),
  }
}
