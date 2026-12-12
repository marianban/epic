import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test, { type TestContext } from 'node:test'
import { create } from 'tar'
import { resolveEpicConfiguration } from '../pi/extensions/epic/configuration.ts'
import {
  ensureCachedSkills,
  type FetchArchive,
} from '../pi/extensions/epic/package-skill-cache.ts'
import { validatePackageSkills } from '../pi/extensions/epic/package-skill-config.ts'
import {
  resolvePackageSkills,
  resolveSkillSource,
} from '../pi/extensions/epic/package-skills.ts'
import type { PackageSkillConfig } from '../pi/extensions/epic/types.ts'

const config: PackageSkillConfig = {
  directory: 'skills',
  planningVersion: '4.3.0',
  required: ['phaser4-core'],
  agents: ['planner', 'implementer', 'reviewer'],
}

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'package-skills-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}

async function writePackage(directory: string) {
  const core = path.join(directory, 'skills', 'phaser4-core')
  await fs.mkdir(core, { recursive: true })
  await fs.writeFile(
    path.join(directory, 'package.json'),
    '{"version":"4.3.1"}'
  )
  await fs.writeFile(
    path.join(core, 'SKILL.md'),
    '---\nname: phaser4-core\ndescription: Phaser rules\n---\nRead me'
  )
  await fs.writeFile(path.join(core, 'reference.md'), 'Example')
}

test('planning version yields to npm lock and then installed version', async (t) => {
  const root = await fixture(t)
  const resolve = () =>
    resolveSkillSource(root, 'phaser', config.planningVersion)
  await assert.rejects(
    resolveSkillSource(root, 'phaser', undefined),
    /planningVersion/
  )
  assert.equal((await resolve()).version, '4.3.0')
  await fs.writeFile(
    path.join(root, 'package-lock.json'),
    JSON.stringify({
      packages: { 'node_modules/phaser': { version: '4.3.2' } },
    })
  )
  assert.equal((await resolve()).version, '4.3.2')
  await writePackage(path.join(root, 'node_modules/phaser'))
  assert.equal((await resolve()).version, '4.3.1')
})

test('installed skills are shared across roles and projects and reused offline', async (t) => {
  const root = await fixture(t)
  const previous = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = path.join(root, 'agent')
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previous
  })
  await writePackage(path.join(root, 'node_modules/phaser'))
  const configuration = await resolveEpicConfiguration(root)
  configuration.packageSkills = {
    phaser: { ...config, planningVersion: '4.3.1' },
  }
  const [planner] = await resolvePackageSkills(
    root,
    configuration,
    'planner',
    undefined
  )
  assert.equal(
    planner.directory,
    path.join(root, 'agent/package-skills/phaser/4.3.1/skills')
  )
  assert.deepEqual(planner.requiredFiles, [
    path.join(planner.directory, 'phaser4-core/SKILL.md'),
  ])
  for (const role of ['implementer', 'reviewer'] as const)
    assert.deepEqual(
      await resolvePackageSkills(
        path.join(root, 'other'),
        configuration,
        role,
        undefined
      ),
      [planner]
    )
  assert.deepEqual(
    await resolvePackageSkills(root, configuration, 'scout', undefined),
    []
  )
})

test('concurrent greenfield loads publish only bundled skills and keep references', async (t) => {
  const root = await fixture(t)
  await writePackage(path.join(root, 'package'))
  const fetchArchive: FetchArchive = async (spec, cwd) => {
    assert.equal(spec, 'phaser@4.3.0')
    const file = path.join(cwd, 'phaser.tgz')
    await create({ cwd: root, file, gzip: true }, ['package'])
    return file
  }
  const load = () =>
    ensureCachedSkills(
      root,
      { name: 'phaser', version: '4.3.0' },
      config,
      fetchArchive
    )
  const [first, second] = await Promise.all([load(), load()])
  assert.deepEqual(first, second)
  assert.deepEqual(await fs.readdir(path.dirname(first.directory)), ['skills'])
  assert.deepEqual(await fs.readdir(first.directory), ['phaser4-core'])
  assert.equal(
    await fs.readFile(
      path.join(first.directory, 'phaser4-core/reference.md'),
      'utf8'
    ),
    'Example'
  )
})

test('missing required skills fail before publishing and on cache hits', async (t) => {
  const root = await fixture(t)
  const installedDirectory = path.join(root, 'package')
  await writePackage(installedDirectory)
  const load = (required: string[]) =>
    ensureCachedSkills(
      root,
      { name: 'phaser', version: '4.3.1', installedDirectory },
      { ...config, required },
      async () => assert.fail('unexpected download')
    )
  await assert.rejects(load(['missing']), /Missing required skill missing/)
  assert.deepEqual(await fs.readdir(path.join(root, 'phaser/4.3.1')), [])
  await load(config.required)
  await assert.rejects(load(['missing']), /Missing required skill missing/)
})

test('package skills reject unsafe paths, unknown roles and version ranges', () => {
  for (const invalid of [
    { directory: '../outside' },
    { planningVersion: '^4.3.0' },
    { agents: ['typo'] },
    { required: ['../outside'] },
  ])
    assert.throws(
      () =>
        validatePackageSkills({
          phaser: { ...config, ...invalid } as PackageSkillConfig,
        }),
      /packageSkills/
    )
  assert.throws(
    () => validatePackageSkills({ '../outside': config }),
    /packageSkills/
  )
})
