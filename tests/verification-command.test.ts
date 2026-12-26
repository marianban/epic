import { nodeExample, shellExample } from '../pi/extensions/epic/verification-runtime.ts'
import { commandVerdict } from '../pi/extensions/epic/verification-command-verdict.ts'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
import { verifyCommand } from '../pi/extensions/epic/verification-command.ts'
import { quoteProcessInvocation } from '../pi/extensions/epic/execution-sandbox.ts'
import type { VerificationOperation } from '../pi/extensions/epic/verification-types.ts'

test('shared examples measure repository files and expose callback misuse', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'verification-examples-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const run = (execution: NonNullable<Parameters<typeof verifyCommand>[0]['execution']>) =>
    verifyCommand(
      { id: 'record', criterionId: 'AC1', expected: 'Record exists', method: 'static', execution },
      root, root, 'examples', 1,
      { signal: new AbortController().signal, remainingMs: () => 5000 },
      4096, 'planned'
    )
  const node = { kind: 'node', source: nodeExample } as const
  const shell = { kind: 'shell', commandProtocol: 'verdict-v1', command: shellExample } as const
  for (const check of [node, shell]) {
    const missing = await run(check)
    assert.equal(missing.outcome, 'fail', missing.actual)
    assert.match(missing.actual, /Missing .*record.txt/)
  }
  await fs.writeFile(path.join(root, 'record.txt'), 'ok')
  for (const check of [node, shell]) {
    const found = await run(check)
    assert.equal(found.outcome, 'pass', found.actual)
  }
  const misuse = await run({ ...node, source: nodeExample.replace('fs.promises.readFile', 'fs.readFile') })
  assert.equal(misuse.outcome, 'inconclusive')
  assert.match(misuse.actual, /cb|callback/i)
})

test('acceptance assertions allow script references and arbitrary build output', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'verification-command-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({
      scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
    })
  )
  await fs.mkdir(path.join(root, '.git'))
  await fs.mkdir(path.join(root, '.pi', 'epics'), { recursive: true })
  // Bubblewrap can create empty mount points for missing protected files.
  const protectedPaths = ['.git/config', '.pi/epics/state.json', '.env']
  for (const name of protectedPaths)
    await fs.writeFile(path.join(root, name), 'original')
  const operation: VerificationOperation = {
    signal: new AbortController().signal,
    remainingMs: () => 5000,
  }
  const pass = ` && echo '{"outcome":"pass","observation":"checked"}'`
  const command =
    `node -e "const p=require('./package.json'); for (const s of ['dev','build','preview']) if(typeof p.scripts?.[s] !== 'string' || !p.scripts[s]) process.exit(1)"` +
    pass
  const obligation = {
    id: 'scripts',
    criterionId: 'AC1',
    expected: 'All project scripts exist',
    method: 'static' as const,
    execution: {
      kind: 'shell' as const,
      commandProtocol: 'verdict-v1' as const,
      command,
    },
  }
  const result = await verifyCommand(
    obligation,
    root,
    root,
    'attempt',
    1,
    operation,
    4096,
    'planned'
  )
  assert.equal(result.outcome, 'pass')
  assert.equal(result.reproduction, command)
  const artifact = result.artifacts[0]
  assert.ok(artifact)
  assert.equal(JSON.parse(await fs.readFile(artifact, 'utf8')).exitCode, 0)
  const build = await verifyCommand(
    {
      ...obligation,
      execution: {
        ...obligation.execution,
        command:
          "mkdir -p arbitrary/build-output && node -e \"const cp=require('child_process');cp.execFileSync('git',['--version']);require('fs').writeFileSync('arbitrary/build-output/result.txt','built')\"" +
          pass,
      },
    },
    root,
    root,
    'attempt',
    1,
    operation,
    4096,
    'planned'
  )
  assert.equal(build.outcome, 'pass')
  assert.equal(
    await fs.readFile(
      path.join(root, 'arbitrary/build-output/result.txt'),
      'utf8'
    ),
    'built'
  )
  await assert.rejects(
    verifyCommand(
      { ...obligation, execution: { ...obligation.execution, command: '   ' } },
      root,
      root,
      'attempt',
      1,
      operation,
      4096,
      'planned'
    ),
    /non-empty string/
  )

  for (const protectedPath of protectedPaths) {
    const denied = await verifyCommand(
      {
        ...obligation,
        execution: {
          ...obligation.execution,
          command: quoteProcessInvocation(process.execPath, [
            '-e',
            `require('fs').writeFileSync(${JSON.stringify(protectedPath)}, 'forbidden')`,
          ]),
        },
      },
      root,
      root,
      'attempt',
      1,
      operation,
      4096,
      'planned'
    )
    assert.equal(denied.outcome, 'inconclusive', protectedPath)
    assert.equal(
      await fs.readFile(path.join(root, protectedPath), 'utf8'),
      'original'
    )
  }

  // Use a sibling outside temporary directories, which are intentionally writable.
  const outside = await fs.mkdtemp(
    path.join(process.cwd(), '.sandbox-boundary-')
  )
  t.after(() => fs.rm(outside, { recursive: true, force: true }))
  const sentinel = path.join(outside, 'keep.txt')
  await fs.writeFile(sentinel, 'preserved')
  const deletion = await verifyCommand(
    {
      ...obligation,
      execution: {
        ...obligation.execution,
        command: quoteProcessInvocation(process.execPath, [
          '-e',
          `require('fs').unlinkSync(${JSON.stringify(sentinel)})`,
        ]),
      },
    },
    root,
    root,
    'attempt',
    1,
    operation,
    4096,
    'planned'
  )
  assert.equal(deletion.outcome, 'inconclusive')
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'preserved')

  t.mock.method(SandboxManager, 'wrapWithSandbox', async () => {
    throw new Error('Sandbox setup failed')
  })
  await assert.rejects(
    verifyCommand(
      {
        ...obligation,
        execution: {
          ...obligation.execution,
          command: 'touch must-not-execute',
        },
      },
      root,
      root,
      'attempt',
      1,
      operation,
      4096,
      'planned'
    ),
    /Sandbox setup failed/
  )
  await assert.rejects(fs.access(path.join(root, 'must-not-execute')))
})

test('only complete explicit verdicts with matching exit codes establish acceptance results', () => {
  const pass = '{"outcome":"pass","observation":"present"}'
  const fail = '{"outcome":"fail","observation":"absent"}'
  assert.deepEqual(commandVerdict(0, pass, false), {
    outcome: 'pass',
    actual: 'present',
  })
  assert.deepEqual(commandVerdict(10, fail, false), {
    outcome: 'fail',
    actual: 'absent',
  })
  for (const [code, output] of [
    [0, ''],
    [1, ''],
    [127, ''],
    [null, fail],
    [0, fail],
    [1, fail],
    [10, pass],
    [0, pass + pass],
    [0, '{'],
    [0, '{}'],
    [0, '{"outcome":"pass","observation":" "}'],
  ] as const) {
    assert.equal(commandVerdict(code, output, false).outcome, 'inconclusive')
  }
  assert.equal(commandVerdict(0, pass, true).outcome, 'inconclusive')
})

test('Node result pipe isolates logs and rejects incomplete checks', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'verification-node-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const run = (source: string, ms = 5000) =>
    verifyCommand(
      {
        id: 'html',
        criterionId: 'page',
        method: 'static',
        expected: 'Mount exists',
        execution: { kind: 'node', source },
      },
      root,
      root,
      'candidate',
      1,
      { signal: new AbortController().signal, remainingMs: () => ms },
      1024,
      'corrected'
    )
  await fs.writeFile(path.join(root, 'index.html'), '<div id="mount">')
  const body =
    'const html=await fs.promises.readFile(path.join(process.cwd(), "index.html"),"utf8"); console.log("noise".repeat(500)); console.error(html); return {passed:/id=[\'"]mount[\'"]/.test(html), observation:`Found ${html}`}'
  const pass = await run(body)
  const saved = JSON.parse(await fs.readFile(pass.artifacts[0], 'utf8'))
  assert.deepEqual(saved.execution, { kind: 'node', source: body })
  assert.equal(pass.outcome, 'pass', pass.actual)
  assert.match(pass.actual, /Found <div/)
  assert.equal((await run(body.replace('mount', 'other'))).outcome, 'fail')
  const ok = 'return {passed:true,observation:"ok"}'
  for (const source of [
    'throw Error("oops")',
    'process.exit(0)',
    'return true',
    'return {passed:1,observation:"x"}',
    'return {passed:true,observation:" "}',
    'return {passed:true,observation:"x".repeat(5000)}',
    'process.exitCode=2;' + ok,
    'fs.writeSync(3,"{}");' + ok,
    'fs.writeFileSync("forbidden","x");' + ok,
  ])
    assert.equal((await run(source)).outcome, 'inconclusive', source)
  await assert.rejects(fs.access(path.join(root, 'forbidden')))
  await assert.rejects(run('while(true){}', 250), /remaining time/)
})
