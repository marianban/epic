import { submissionMetricsValidator } from './submission-metrics.ts'
import type { EpicEvent } from './types.ts'

function counters(role: string, tool: string) {
  return {
    role,
    tool,
    sessions: 0,
    attempts: 0,
    accepted: 0,
    firstTry: 0,
    successfulRetries: 0,
    exhausted: 0,
    identical: 0,
    unchanged: 0,
    retryMs: 0,
    exampleRetries: 0,
    exampleRecoveries: 0,
    codes: new Map<string, number>(),
  }
}

export function submissionStats(events: readonly EpicEvent[]) {
  const groups = new Map<string, ReturnType<typeof counters>>()
  for (const { type, payload, id } of events) {
    if (type !== 'agent_finished' || payload.submissionMetrics === undefined)
      continue
    const { role, submissionMetrics: m } = payload
    if (
      typeof role !== 'string' ||
      !/^[a-z-]+$/.test(role) ||
      !submissionMetricsValidator.check(m)
    )
      throw new Error('Invalid submission metrics in event ' + id)
    const key = role + '/' + m.tool
    const row = groups.get(key) ?? counters(role, m.tool)
    groups.set(key, row)
    row.sessions++
    row.attempts += m.attempts
    if (m.accepted) {
      row.accepted++
      row.successfulRetries += m.attempts - 1
      if (m.attempts === 1) row.firstTry++
    }
    if (m.exhausted) row.exhausted++
    row.identical += m.identical
    row.unchanged += m.unchanged
    row.retryMs += m.retryMs
    row.exampleRetries += m.exampleRetries
    row.exampleRecoveries += m.exampleRecoveries
    for (const [code, count] of Object.entries(m.errorCodes))
      row.codes.set(code, (row.codes.get(code) ?? 0) + count)
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.retryMs - a.retryMs ||
      a.role.localeCompare(b.role) ||
      a.tool.localeCompare(b.tool)
  )
}

function rate(n: number, total: number) {
  return total ? `${n}/${total} (${Math.round((100 * n) / total)}%)` : '—'
}

function duration(ms: number) {
  if (ms < 1000) return Math.round(ms) + ' ms'
  const seconds = Math.round(ms / 1000)
  return seconds < 60
    ? seconds + 's'
    : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
}

export function submissionReport(events: readonly EpicEvent[]) {
  const rows = submissionStats(events)
  const title = '## Epic submission statistics'
  if (!rows.length)
    return title + '\n\nNo structured submission statistics recorded.\n'
  const attempts = rows.reduce((sum, row) => sum + row.attempts, 0)
  const rejected = rows.reduce(
    (sum, row) => sum + row.attempts - row.accepted,
    0
  )
  const retries = rows.reduce(
    (sum, row) => sum + row.attempts - row.sessions,
    0
  )
  const retryMs = rows.reduce((sum, row) => sum + row.retryMs, 0)
  const label = (row: (typeof rows)[number]) =>
    `| ${row.role} | \`${row.tool}\` |`
  return [
    title,
    '',
    `${attempts} calls, ${rejected} rejected, ${retries} retries. Total time between rejections and retries was ${duration(retryMs)}.`,
    '',
    '| Agent | Tool | First try | Calls | Rejected | Retries | Avg. retries per success | Exhausted | Retry time |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map(
      (row) =>
        `${label(row)} ${rate(row.firstTry, row.sessions)} | ${row.attempts} | ${rate(row.attempts - row.accepted, row.attempts)} | ${row.attempts - row.sessions} | ${row.accepted ? (row.successfulRetries / row.accepted).toFixed(2) : '—'} | ${row.exhausted} | ${duration(row.retryMs)} |`
    ),
    '',
    ...(rejected
      ? [
          '| Agent | Tool | Identical retries | Unchanged fields | Success after example | Most frequent errors |',
          '|---|---|---:|---:|---:|---|',
          ...rows
            .filter((row) => row.attempts > row.accepted)
            .map((row) => {
              const codes = [...row.codes]
                .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
                .slice(0, 3)
                .map(([code, n]) => `\`${code}\` × ${n}`)
                .join(', ')
              return `${label(row)} ${row.identical} | ${row.unchanged} | ${rate(row.exampleRecoveries, row.exampleRetries)} | ${codes || '—'} |`
            }),
          '',
        ]
      : []),
    'Includes finished agent invocations with recorded submissions. First try counts sessions accepted on the first call. Retry time sums gaps within each session.',
    'Unchanged fields counts edited retries with repeated invalid values. Success after example counts immediate retries accepted after a concrete field example. Errors count individual issues.',
    '',
  ].join('\n')
}
