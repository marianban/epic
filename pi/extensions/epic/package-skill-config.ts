import { CANONICAL_AGENT_ROLE_ORDER } from './agent-profiles.ts'
import type { PackageSkillConfig } from './types.ts'

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const segment = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/
const version =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\w-]+(?:\.[\w-]+)*)?$/

export function exactVersion(value: unknown, field: string): string {
  if (typeof value !== 'string' || !version.test(value))
    throw new Error(
      `${field} requires an exact package version, got ${String(value)}.`
    )
  return value
}

export function validatePackageSkills(
  entries: Record<string, PackageSkillConfig> | undefined
): Record<string, PackageSkillConfig> {
  if (entries === undefined) return {}
  if (!entries || typeof entries !== 'object' || Array.isArray(entries))
    throw new Error(
      'Invalid epic configuration packageSkills: expected an object.'
    )
  for (const [name, config] of Object.entries(entries)) {
    const field = `packageSkills.${name}`
    if (!packageName.test(name))
      throw new Error(`Invalid npm package name in ${field}.`)
    if (
      typeof config?.directory !== 'string' ||
      !config.directory.split('/').every((part) => segment.test(part))
    )
      throw new Error(
        `Invalid ${field}.directory: expected a package-relative directory.`
      )
    if (config.planningVersion !== undefined)
      exactVersion(config.planningVersion, `${field}.planningVersion`)
    if (
      !Array.isArray(config.required) ||
      !config.required.every(
        (skill) => typeof skill === 'string' && segment.test(skill)
      )
    )
      throw new Error(`Invalid ${field}.required: expected skill names.`)
    if (
      !Array.isArray(config.agents) ||
      !config.agents.length ||
      !config.agents.every((role) => CANONICAL_AGENT_ROLE_ORDER.includes(role))
    )
      throw new Error(
        `Invalid ${field}.agents: expected one or more known roles.`
      )
  }
  return entries
}
