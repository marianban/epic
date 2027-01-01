import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type {
  ExtensionAPI,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import { resolveEpicConfiguration } from '../pi/extensions/epic/configuration.ts'
import { shellSyntaxError } from '../pi/extensions/epic/shell-syntax.ts'
import epicToolGuard from '../pi/extensions/epic/tools.ts'

test('shell validation parses multiline input without running substitutions or redirects', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shell-syntax-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  assert.equal(
    shellSyntaxError(
      `echo "$(touch '${root}/substitution')" > '${root}/redirect'
if true; then exit 7; fi`,
      2000
    ),
    undefined
  )
  assert.deepEqual(await fs.readdir(root), [])
  assert.ok(shellSyntaxError('echo ok\nif true; then', 2000))
  assert.ok(shellSyntaxError('echo "unfinished', 2000))
  assert.ok(shellSyntaxError('echo ok\0bad', 2000))
})

test('child guard offers single and batch syntax checks with per-command diagnostics', async () => {
  const tools: ToolDefinition[] = []
  const guard: Pick<ExtensionAPI, 'registerTool' | 'on'> = {
    registerTool(tool) {
      tools.push(tool as ToolDefinition)
    },
    on() {
      return () => undefined
    },
  }
  epicToolGuard(guard as ExtensionAPI)
  const checks = tools.find((t) => t.name === 'validate_verification_checks')
  assert.ok(checks)
  const compiled = await checks.execute(
    'id',
    {
      checks: [
        {
          id: 'ok',
          execution: { kind: 'node', source: 'throw Error("never run")' },
        },
        { id: 'ok', execution: { kind: 'node', source: 'return /[/' } },
        {
          id: 'shell',
          execution: {
            kind: 'shell',
            command: 'if true',
            commandProtocol: 'verdict-v1',
          },
        },
      ],
    },
    undefined,
    undefined,
    {} as never
  )
  assert.deepEqual(
    (compiled.details as { results: { valid: boolean }[] }).results.map(
      (r) => r.valid
    ),
    [true, false, false]
  )
  const batchResults = compiled.details as { results: { issues: { code: string }[] }[] }
  assert.deepEqual(batchResults.results[1].issues.map(issue => issue.code), ['invalid_javascript', 'duplicate_check'])
  const tool = tools.find((t) => t.name === 'validate_shell_command')
  assert.ok(tool)
  const execute = (args: object) =>
    tool.execute('id', args, undefined, undefined, {} as never)
  const single = await execute({ command: 'exit 9' })
  assert.deepEqual(single.details, {
    valid: true,
    results: [{ id: 'command', valid: true }],
  })
  const commands = [
    { id: 'a', command: 'echo "broken' },
    { id: 'b', command: 'exit 9' },
  ]
  const batch = await execute({ commands })
  const details = batch.details as {
    valid: boolean
    results: { id: string; code?: string; message?: string }[]
  }
  assert.equal(details.valid, false)
  assert.equal(details.results[0].id, 'a')
  assert.equal(details.results[0].code, 'invalid_shell_syntax')
  assert.ok(details.results[0].message)
  assert.deepEqual(details.results[1], { id: 'b', valid: true })
  assert.deepEqual(batch.content, [
    { type: 'text', text: JSON.stringify(details) },
  ])
  await assert.rejects(execute({ command: 'true', commands }), /exactly one/)
  await assert.rejects(
    execute({ commands: [commands[0], commands[0]] }),
    /unique ID/
  )
})

test('configuration checks shell commands by field and leaves baseline paths alone', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shell-config-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, '.pi'))
  const load = async (checks: object) => {
    await fs.writeFile(
      path.join(root, '.pi', 'epic.config.json'),
      JSON.stringify({ checks })
    )
    return resolveEpicConfiguration(root)
  }
  for (const key of ['fast', 'full', 'final'])
    await assert.rejects(
      load({ [key]: ['true', 'echo "oops'] }),
      (error) =>
        error instanceof Error && error.message.includes(`checks.${key}[1]`)
    )
  for (const key of ['focusedTests', 'fallow'])
    await assert.rejects(
      load({ [key]: 'echo "oops' }),
      (error) =>
        error instanceof Error && error.message.includes(`checks.${key}:`)
    )
  await load({ fast: ['exit 7'], fallowBaseline: "project's baseline.json" })
})
