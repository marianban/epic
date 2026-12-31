import { visibleWidth } from '@earendil-works/pi-tui'
import type { Theme } from '@earendil-works/pi-coding-agent'
import type { CriteriaProgress } from '../types.ts'

// Use the fixed ANSI color cube so black text stays legible in light themes too.
const backgrounds = { pass: 83, fail: 203, inc: 221, recheck: 117 }

function tag(count: number, label: keyof typeof backgrounds): string {
  return `\x1b[38;5;16;48;5;${backgrounds[label]}m ${count} ${label} \x1b[39;49m`
}

export function criteriaTags(counts: CriteriaProgress, theme: Theme): string[] {
  return [
    tag(counts.passed, 'pass'),
    ...(counts.failed ? [tag(counts.failed, 'fail')] : []),
    ...(counts.inconclusive ? [tag(counts.inconclusive, 'inc')] : []),
    ...(counts.recheck ? [tag(counts.recheck, 'recheck')] : []),
    theme.fg('text', `/ ${counts.total}`),
  ]
}

export function criteriaLines(
  parts: string[],
  width: number,
  theme: Theme
): string[] {
  const lines = [theme.fg('muted', 'Criteria')]
  for (const part of parts) {
    const index = lines.length - 1
    if (visibleWidth(lines[index]) + 1 + visibleWidth(part) > width)
      lines.push(part)
    else lines[index] += ' ' + part
  }
  return lines
}
