import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getAgentDir } from '@earendil-works/pi-coding-agent'
import {
  ensureCachedSkills,
  packSkills,
  type SkillSource,
} from './package-skill-cache.ts'
import { exactVersion } from './package-skill-config.ts'
import type { AgentRole, ResolvedEpicConfiguration } from './types.ts'

async function readMetadata(file: string) {
  try {
    const data: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error(`Invalid package metadata at ${file}.`)
    return data as {
      version?: unknown
      packages?: Record<string, { version: unknown }>
      dependencies?: Record<string, { version: unknown }>
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

export async function resolveSkillSource(
  root: string,
  name: string,
  planningVersion: string | undefined
): Promise<SkillSource> {
  const key = `node_modules/${name}`
  const installedDirectory = path.join(root, key)
  const manifest = path.join(installedDirectory, 'package.json')
  const installed = await readMetadata(manifest)
  if (installed)
    return {
      name,
      installedDirectory,
      version: exactVersion(installed.version, manifest),
    }
  const lock = await readMetadata(path.join(root, 'package-lock.json'))
  const locked = lock?.packages
    ? lock.packages[key]
    : lock?.dependencies?.[name]
  if (locked)
    return {
      name,
      version: exactVersion(locked.version, `package-lock.json ${name}`),
    }
  if (!planningVersion)
    throw new Error(
      `Cannot resolve ${name} skills. Install the package or specify packageSkills.${name}.planningVersion.`
    )
  return { name, version: planningVersion }
}

export type AgentSkills = Awaited<ReturnType<typeof ensureCachedSkills>>[]

export async function resolvePackageSkills(
  root: string,
  configuration: ResolvedEpicConfiguration,
  role: AgentRole | undefined,
  signal: AbortSignal | undefined
): Promise<AgentSkills> {
  const skills: AgentSkills = []
  for (const [name, config] of Object.entries(configuration.packageSkills)) {
    if (role && !config.agents.includes(role)) continue
    const source = await resolveSkillSource(root, name, config.planningVersion)
    skills.push(
      await ensureCachedSkills(
        path.join(getAgentDir(), 'package-skills'),
        source,
        config,
        (spec, cwd) =>
          packSkills(spec, cwd, configuration.commandTimeoutMs, signal)
      )
    )
  }
  return skills
}

export function packageSkillPrompt(skills: AgentSkills) {
  return skills
    .map(({ spec, requiredFiles }) =>
      [
        `Use the bundled guidance for ${spec}. Consult additional skills relevant to your task.`,
        ...requiredFiles.map(
          (file) =>
            `Before starting your task, read the required skill at ${file}.`
        ),
      ].join('\n')
    )
    .join('\n')
}
