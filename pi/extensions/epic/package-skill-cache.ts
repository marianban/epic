import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { loadSkillsFromDir } from '@earendil-works/pi-coding-agent'
import { extract } from 'tar'
import type { PackageSkillConfig } from './types.ts'

export interface SkillSource {
  name: string
  version: string
  installedDirectory?: string
}

export type FetchArchive = (spec: string, cwd: string) => Promise<string>

export async function packSkills(
  spec: string,
  cwd: string,
  timeout: number,
  signal: AbortSignal | undefined
) {
  const { stdout } = await promisify(execFile)(
    'npm',
    ['pack', spec, '--ignore-scripts', '--silent'],
    { cwd, timeout, signal }
  )
  return path.join(cwd, path.basename(stdout.trim()))
}

async function populate(
  source: SkillSource,
  directory: string,
  staging: string,
  fetchArchive: FetchArchive
) {
  const destination = path.join(staging, 'skills')
  if (source.installedDirectory) {
    const from = path.join(source.installedDirectory, directory)
    const relative = path.relative(
      await fs.realpath(source.installedDirectory),
      await fs.realpath(from)
    )
    if (relative.startsWith('..'))
      throw new Error(`Skill directory escapes package: ${from}`)
    await fs.cp(from, destination, {
      recursive: true,
      async filter(file) {
        const stat = await fs.lstat(file)
        if (!stat.isDirectory() && !stat.isFile())
          throw new Error(`Unsupported skill file: ${file}`)
        return true
      },
    })
  } else {
    const file = await fetchArchive(`${source.name}@${source.version}`, staging)
    const prefix = `package/${directory}/`
    await fs.mkdir(destination)
    await extract({
      file,
      cwd: destination,
      strip: prefix.split('/').length - 1,
      strict: true,
      filter: (name, entry) =>
        name.startsWith(prefix) &&
        'type' in entry &&
        entry.type === 'File' &&
        !name.split('/').includes('..'),
    })
  }
  return destination
}

function validate(directory: string, spec: string, required: string[]) {
  const { skills } = loadSkillsFromDir({ dir: directory, source: spec })
  const files = required.map((name) => {
    const skill = skills.find((skill) => skill.name === name)
    if (!skill)
      throw new Error(
        `Missing required skill ${name} for ${spec} in ${directory}.`
      )
    return skill.filePath
  })
  if (!skills.length)
    throw new Error(`No usable skills for ${spec} in ${directory}.`)
  return files
}

export async function ensureCachedSkills(
  cacheRoot: string,
  source: SkillSource,
  config: PackageSkillConfig,
  fetchArchive: FetchArchive
) {
  const spec = `${source.name}@${source.version}`
  const parent = path.join(cacheRoot, source.name, source.version)
  const directory = path.join(parent, 'skills')
  const existing = await fs
    .stat(directory)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  if (!existing) {
    await fs.mkdir(parent, { recursive: true })
    const staging = await fs.mkdtemp(path.join(parent, '.pending-'))
    try {
      const prepared = await populate(
        source,
        config.directory,
        staging,
        fetchArchive
      )
      validate(prepared, spec, config.required)
      try {
        await fs.rename(prepared, directory)
      } catch (error) {
        // A concurrent epic may have published this version first.
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error
      }
    } finally {
      await fs.rm(staging, { recursive: true, force: true })
    }
  }
  return {
    spec,
    directory,
    requiredFiles: validate(directory, spec, config.required),
  }
}
