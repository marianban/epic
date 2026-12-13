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

/** Only a successful tool execution can commit the original, uncoerced arguments. */
export class ImplementerSubmission {
  private pending?: { id: string; args: unknown }
  private readonly seen = new Set<string>()
  private readonly browserSmoke: boolean
  result?: ImplementerResult

  constructor(browserSmoke: boolean) {
    this.browserSmoke = browserSmoke
  }

  observe(event: Record<string, unknown>): void {
    if (
      event.toolName !== implementerToolName ||
      (event.type !== 'tool_execution_start' &&
        event.type !== 'tool_execution_end')
    )
      return
    const id = event.toolCallId
    if (typeof id !== 'string' || !id || this.result)
      throw new Error('Invalid or post-terminal implementation submission.')
    if (event.type === 'tool_execution_start') {
      if (this.pending || this.seen.has(id))
        throw new Error('Duplicate or concurrent implementation submission.')
      this.seen.add(id)
      this.pending = { id, args: event.args }
      return
    }
    if (this.pending?.id !== id)
      throw new Error('Implementation submission has no matching call.')
    const { args } = this.pending
    this.pending = undefined
    if (event.isError === true) return
    const result = event.result
    const details =
      result &&
      typeof result === 'object' &&
      'details' in result &&
      result.details
    if (
      event.isError !== false ||
      !details ||
      typeof details !== 'object' ||
      !('kind' in details) ||
      details.kind !== implementerResultKind
    )
      throw new Error('Invalid implementation submission acknowledgement.')
    this.result = validateSubmission(args, this.browserSmoke)
  }
}
