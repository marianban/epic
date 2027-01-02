export function rate(n: number, total: number) {
  return total ? `${n}/${total} (${Math.round((100 * n) / total)}%)` : '—'
}

export function duration(ms: number) {
  if (ms < 1000) return Math.round(ms) + ' ms'
  const seconds = Math.round(ms / 1000)
  return seconds < 60
    ? seconds + 's'
    : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
}
