import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import type {
  ExtensionAPI,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import {
  listsGitChanges,
  registerProjectChangesTool,
} from '../pi/extensions/epic/project-changes.ts'
import { validateSubmittedPlan } from '../pi/extensions/epic/verification-plan.ts'

test('inspect_project_changes returns the task delta including commits, tracked deletes and nested untracked files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspect-changes-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    promisify(execFile)('git', args, { cwd: root })
  await git('init', '-q')
  await git('config', 'user.name', 'Test')
  await git('config', 'user.email', 'test@example.com')
  await fs.writeFile(path.join(root, 'old'), 'old')
  await git('add', '.')
  await git('commit', '-qm', 'initial')
  const baseline = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('rm', 'old')
  await git('commit', '-qm', 'delete')
  await fs.mkdir(path.join(root, '.pi'))
  await fs.writeFile(path.join(root, '.pi/state'), '{}')
  await fs.mkdir(path.join(root, 'src'))
  await fs.writeFile(path.join(root, 'src/a b.js'), '')
  const tools: ToolDefinition[] = []
  registerProjectChangesTool(
    {
      registerTool: (tool) => {
        tools.push(tool as ToolDefinition)
      },
    } as ExtensionAPI,
    root,
    baseline
  )
  const [tool] = tools
  assert.equal(tool.name, 'inspect_project_changes')
  const output = await tool.execute('id', {}, undefined, undefined, {} as never)
  assert.deepEqual((output.details as { changes: unknown }).changes, [
    { path: 'old', kind: 'delete' },
    { path: 'src/a b.js', kind: 'create' },
  ])
  assert.deepEqual(output.content, [
    { type: 'text', text: JSON.stringify(output.details) },
  ])
})

test('plan validation rejects generated change commands and ambiguous project change checks', () => {
  const criteria = [{ id: 'C', text: 'Keep ignore rules unchanged' }]
  const validate = (check: object, fileHints?: object) =>
    validateSubmittedPlan(
      {
        version: 1,
        criterionVersion: 1,
        ...(fileHints && { fileHints }),
        criteria,
        obligations: [
          {
            id: 'O',
            criterionId: 'C',
            expected: criteria[0].text,
            method: 'project_changes',
            ...check,
          },
        ],
      },
      criteria,
      1,
      1
    )
  const valid = { changeCheck: 'scope' }
  validate(valid)
  const hints = { changed: ['src/a.ts'], unchanged: ['.gitignore'], new: ['test/a.ts'] }
  assert.deepEqual(validate(valid, hints).fileHints, hints)
  validate(valid, { new: ['test/a.ts'] })
  for (const invalid of [
    { changed: ['../x'] }, { unchanged: ['.pi/epics/state.json'] },
    { new: ['.env'] }, { new: ['src/*'] }, { changed: ['a', 'a'] },
    { changed: ['a'], new: ['a'] }, { only: ['a'] },
  ]) assert.throws(() => validate(valid, invalid), /fileHints/)
  for (const changeCheck of ['changed', 'unchanged', 'only'])
    assert.throws(() => validate({ changeCheck, paths: ['src/a.ts'] }), /changeCheck/)
  for (const command of [
    'git status --short',
    'git diff --name-only',
    'git -C . ls-files',
    'execFileSync("git",["status","--short"])',
  ]) {
    assert.throws(
      () =>
        validate({ method: 'static', execution:{kind:'shell', command, commandProtocol: 'verdict-v1'} }),
      /project_changes/
    )
    assert.equal(listsGitChanges(command, false), true)
  }
  assert.equal(listsGitChanges('git diff --check', true), false)
  assert.equal(listsGitChanges('git diff -- src/main.ts', false), false)
  for (const check of [
    {},
    { ...valid, paths: ['src/a.ts'] },
    { ...valid, fileHints: hints },
    { ...valid, command: 'true', commandProtocol: 'verdict-v1' },
    { ...valid, steps: [{ action: 'inspect', expression: 'true' }] },
  ])
    assert.throws(() => validate(check))
})
