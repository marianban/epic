import assert from 'node:assert/strict'
import test from 'node:test'
import { renderPrompt } from '../pi/extensions/epic/prompt-template.ts'

test('Epic prompt values preserve Markdown, whitespace, and literal tokens', () => {
  const feedback = '## Review\n\n- Keep `{{literalToken}}` and $& unchanged.\n'

  assert.equal(
    renderPrompt('sections/implementer-repair', { repairFeedback: feedback }),
    `Repair feedback:\n${feedback}`
  )
  assert.equal(
    renderPrompt('sections/implementer-repair', { repairFeedback: '' }),
    'Repair feedback:\n'
  )
})

test('Epic reports the template path and name of a missing token', () => {
  assert.throws(
    () => renderPrompt('sections/implementer-repair', {}),
    /Missing value for \{\{repairFeedback\}\} in Epic prompt template .*[\\/]pi[\\/]prompts[\\/]sections[\\/]implementer-repair\.md/
  )
})

test('Epic reports the resolved path of an unavailable prompt template', () => {
  assert.throws(
    () => renderPrompt('missing-test-template', {}),
    /Cannot read Epic prompt template .*[\\/]pi[\\/]prompts[\\/]missing-test-template\.md/
  )
})
