import {
  arr,
  lit,
  compile,
  int,
  num,
  obj,
  oneOf,
  opt,
  str,
  type Static,
} from '@earendil-works/pi-schema'
import type { EpicClock } from './types.ts'

const tool = oneOf([
  'browser_verify',
  'browser_video_frames',
  'browser_conclude',
  'browser_conclude_explicit',
])
const browserTool = compile(tool)
const bytes = int({ minimum: 0 })
const code = str({ pattern: '^[A-Z][A-Z0-9_]{0,79}$' })
const issues = compile(
  obj({
    accepted: lit(false),
    issues: arr(
      obj({
        code,
        path: str(),
        message: str(),
      }),
      { minItems: 1 }
    ),
  })
)
const call = obj({
  tool,
  inputBytes: bytes,
  responseBytes: bytes,
  codes: arr(code, { uniqueItems: true }),
  retryMs: opt(num({ minimum: 0 })),
})
export const browserMetricsValidator = compile(arr(call))
type Call = Static<typeof call>

function errorCodes(text: string) {
  if (text.startsWith('Validation failed for tool '))
    return ['SCHEMA_VALIDATION']
  if (text.startsWith('Browser verification failed: ')) {
    if (text.includes('Use measurement keys from')) return ['MEASUREMENT_KEYS']
    if (text.includes('Use a measurement caseId from'))
      return ['MEASUREMENT_CASE']
    if (text.includes('intervalMs: missing')) return ['MISSING_INTERVAL']
    if (text.includes('Expected an async Playwright function body'))
      return ['PLAYWRIGHT_SYNTAX']
    if (/steps\[\d+\]\./.test(text)) return ['INVALID_STEP']
    return ['BROWSER_ERROR']
  }
  if (text.startsWith('{')) {
    let result: unknown
    try {
      result = JSON.parse(text)
    } catch {
      return ['TOOL_ERROR']
    }
    if (issues.check(result))
      return [...new Set(result.issues.map((issue) => issue.code))]
  }
  return ['TOOL_ERROR']
}

function responseText(result: unknown) {
  if (
    !result ||
    typeof result !== 'object' ||
    !('content' in result) ||
    !Array.isArray(result.content)
  )
    throw new Error('Missing browser tool result content.')
  return result.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

/** Collect completed calls without retaining arguments, screenshots or result text. */
export class BrowserToolMeter {
  private readonly clock: EpicClock
  private readonly calls: Call[] = []
  private readonly rejectedAt = new Map<string, number>()
  private readonly pending = new Map<
    string,
    { tool: Call['tool']; key?: string; inputBytes: number; started: number }
  >()
  constructor(clock: EpicClock) {
    this.clock = clock
  }

  observe(event: Record<string, unknown>) {
    const { type, toolName, toolCallId, args } = event
    if (
      (type !== 'tool_execution_start' && type !== 'tool_execution_end') ||
      !browserTool.check(toolName)
    )
      return
    if (typeof toolCallId !== 'string' || !toolCallId)
      throw new Error('Invalid browser tool call ID.')
    if (type === 'tool_execution_start') {
      if (this.pending.has(toolCallId))
        throw new Error('Duplicate browser tool call.')
      const obligation =
        args &&
        typeof args === 'object' &&
        'obligationId' in args &&
        args.obligationId
      const family =
        toolName === 'browser_conclude_explicit' ? 'browser_conclude' : toolName
      const key =
        typeof obligation === 'string' && obligation
          ? family + '/' + obligation
          : undefined
      this.pending.set(toolCallId, {
        tool: toolName,
        key,
        inputBytes: Buffer.byteLength(JSON.stringify(args)),
        started: this.clock.nowMs(),
      })
      return
    }
    const start = this.pending.get(toolCallId)
    if (!start || start.tool !== toolName || typeof event.isError !== 'boolean')
      throw new Error('Invalid or unmatched browser tool result.')
    this.pending.delete(toolCallId)
    const text = responseText(event.result)
    if (
      event.isError &&
      event.durationMs === undefined &&
      text === 'Operation aborted'
    )
      return
    const { key, inputBytes, started } = start
    const previous = key === undefined ? undefined : this.rejectedAt.get(key)
    this.calls.push({
      tool: toolName,
      inputBytes,
      responseBytes: Buffer.byteLength(text),
      codes: event.isError ? errorCodes(text) : [],
      ...(previous === undefined
        ? {}
        : { retryMs: Math.max(0, started - previous) }),
    })
    if (key !== undefined) {
      if (event.isError) this.rejectedAt.set(key, this.clock.nowMs())
      else this.rejectedAt.delete(key)
    }
  }

  eventFields() {
    return this.calls.length ? { browserToolMetrics: this.calls } : {}
  }
}
