import { visibleWidth } from '@earendil-works/pi-tui'
import { stripVTControlCharacters } from 'node:util'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Theme } from '@earendil-works/pi-coding-agent'
import { CurrentTask } from '../pi/extensions/epic/dashboard/components/current-task.ts'
import { formatDuration } from '../pi/extensions/epic/dashboard/formatting.ts'
import type { CurrentTaskDashboardState } from '../pi/extensions/epic/dashboard/types.ts'

const identityTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  inverse: (text: string) => text,
} as unknown as Theme
test('current task duration formatter is stable', () => {
  assert.equal(formatDuration(65_000), '01:05')
})

test('current task panel uses the concise Task label', () => {
  const state: CurrentTaskDashboardState = {
    id: 'task-1',
    index: 1,
    totalTasks: 1,
    name: 'Implement it',
    status: 'in-progress',
    agentTimeMs: 65_000,
    attempt: { current: 1 },
    criteria: { passed: 0, failed: 0, inconclusive: 0, total: 1 },
  }

  const output = new CurrentTask(state, identityTheme).render(80).join('\n')
  assert.ok(output.includes('\x1b[38;5;16;48;5;83m 0 pass \x1b[39;49m / 1'))
  assert.doesNotMatch(output, / fail | inc /)
  const panel = new CurrentTask(
    {
      ...state,
      criteria: { passed: 2, failed: 1, inconclusive: 2, total: 5 },
    },
    identityTheme
  )
  for (const width of [18, 32, 58, 80, 120]) {
    const lines = panel.render(width)
    assert.ok(lines.every((line) => visibleWidth(line) <= width))
    const text = lines.join('\n')
    assert.ok(text.includes('\x1b[38;5;16;48;5;83m 2 pass \x1b[39;49m'))
    assert.ok(text.includes('\x1b[38;5;16;48;5;203m 1 fail \x1b[39;49m'))
    assert.ok(text.includes('\x1b[38;5;16;48;5;221m 2 inc \x1b[39;49m'))
    assert.match(
      stripVTControlCharacters(text),
      /2 pass[\s│]+1 fail[\s│]+2 inc[\s│]+\/ 5/
    )
  }
  const interrupted = new CurrentTask({
    ...state,
    criteria: { passed: 0, failed: 1, recheck: 4, inconclusive: 0, total: 5 },
  }, identityTheme)
  assert.match(stripVTControlCharacters(interrupted.render(80).join('\n')), /1 fail[\s│]+4 recheck[\s│]+\/ 5/)
  assert.match(output, /TASK/)
  assert.doesNotMatch(output, /CURRENT TASK/)
})
