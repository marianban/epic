import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import * as os from 'node:os'
import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import test from 'node:test'
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
import { canonicalTemporaryPaths, wrapSandboxedInvocation, wrapSourceReviewInvocation } from '../pi/extensions/epic/execution-sandbox.ts'

test('execution sandbox allows canonical temporary directory aliases', () => {
  const paths = canonicalTemporaryPaths()

  assert.ok(paths.includes(path.resolve(os.tmpdir())))
  assert.ok(paths.includes('/tmp'))
  assert.ok(paths.includes('/var/tmp'))

  if (process.platform === 'darwin') {
    assert.ok(paths.includes('/private/tmp'))
    assert.ok(paths.includes('/private/var/tmp'))
  }
})

test('missing sandbox dependencies reject execution before initialization or wrapping', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sandbox-dependencies-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  t.mock.method(SandboxManager, 'checkDependencies', () => ({
    errors: ['Required executable missing'], warnings: [],
  }))
  const initialize = t.mock.method(SandboxManager, 'initialize', async () => undefined)
  const wrap = t.mock.method(SandboxManager, 'wrapWithSandbox', async () => 'must not run')
  await assert.rejects(
    wrapSandboxedInvocation(root, 'node', ['--version'], undefined),
    /Required executable missing/
  )
  assert.equal(initialize.mock.callCount(), 0)
  assert.equal(wrap.mock.callCount(), 0)
})

test('source review sandbox hides epic history from aliases and recursive searches', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'source-isolation-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const history = path.join(root, '.pi', 'epics')
  await fs.mkdir(history, { recursive: true })
  await fs.writeFile(path.join(history, 'review.txt'), 'previous verdict')
  await fs.symlink(history, path.join(root, 'alias'))
  await fs.writeFile(path.join(root, 'scene.js'), 'current source')
  const command = await wrapSourceReviewInvocation(root, process.execPath, ['-e', `
    const fs = require('node:fs')
    const assert = require('node:assert/strict')
    assert.equal(fs.readFileSync('scene.js', 'utf8'), 'current source')
    for (const dir of ['.pi/epics', 'alias']) {
      assert.throws(() => fs.readFileSync(dir + '/review.txt'))
      try {
        assert.ok(!fs.readdirSync(dir).includes('review.txt'))
      } catch (error) {
        assert.ok(['EACCES', 'EPERM', 'ENOENT'].includes(error.code))
      }
    }
  `], undefined)
  await promisify(execFile)('/bin/bash', ['-c', command], { cwd: root })
})
