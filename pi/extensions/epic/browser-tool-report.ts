import { browserMetricsValidator } from './browser-tool-metrics.ts'
import { duration, rate } from './metric-format.ts'
import type { EpicEvent } from './types.ts'

function counters(tool: string) {
  return {
    tool,
    calls: 0,
    rejected: 0,
    firstTry: 0,
    retries: 0,
    retryMs: 0,
    inputBytes: 0,
    responseBytes: 0,
    codes: new Map<string, number>(),
  }
}

export function browserToolStats(events: readonly EpicEvent[]) {
  const groups = new Map<string, ReturnType<typeof counters>>()
  for (const { id, type, payload } of events) {
    const metrics = payload.browserToolMetrics
    if (type !== 'agent_finished' || metrics === undefined) continue
    if (payload.role !== 'verifier' || !browserMetricsValidator.check(metrics))
      throw new Error('Invalid browser tool metrics in event ' + id)
    for (const call of metrics) {
      const row = groups.get(call.tool) ?? counters(call.tool)
      groups.set(call.tool, row)
      row.calls++
      row.inputBytes += call.inputBytes
      row.responseBytes += call.responseBytes
      if (call.codes.length) row.rejected++
      if (call.retryMs !== undefined) {
        row.retries++
        row.retryMs += call.retryMs
      } else if (!call.codes.length) row.firstTry++
      for (const code of call.codes)
        row.codes.set(code, (row.codes.get(code) ?? 0) + 1)
    }
  }
  return [...groups.values()].sort((a, b) => a.tool.localeCompare(b.tool))
}

export function browserToolReport(events: readonly EpicEvent[]) {
  const rows = browserToolStats(events)
  if (!rows.length) return ''
  const calls = rows.reduce((n, r) => n + r.calls, 0)
  const rejected = rows.reduce((n, r) => n + r.rejected, 0)
  const errors = rows.flatMap((row) =>
    [...row.codes]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([code, n]) => `| \`${row.tool}\` | \`${code}\` | ${n} |`)
  )
  return [
    '## Browser tool reliability',
    '',
    `${calls} completed calls, ${rate(rejected, calls)} rejected. Tool success includes accepted fail and inconclusive judgments.`,
    '',
    '| Tool | Calls | Rejected | First try | Retries | Retry time | Avg. input bytes | Avg. response text bytes |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map(
      (r) =>
        `| \`${r.tool}\` | ${r.calls} | ${rate(r.rejected, r.calls)} | ${rate(r.firstTry, r.calls - r.retries)} | ${r.retries} | ${duration(r.retryMs)} | ${Math.round(r.inputBytes / r.calls)} | ${Math.round(r.responseBytes / r.calls)} |`
    ),
    '',
    'A retry is the next call after a rejection for the same obligation and tool within one verifier invocation. Both conclusion tools share retries. Retry time sums gaps from rejection to retry start.',
    'First try measures success on calls that were not retries. Sizes use UTF-8 bytes of compact JSON arguments and response text, excluding images and internal details.',
    '',
    ...(errors.length
      ? [
          '| Tool | Error code | Affected calls |',
          '|---|---|---:|',
          ...errors,
          '',
          'Each code counts once per affected call. A call can have several codes.',
          '',
        ]
      : []),
  ].join('\n')
}
