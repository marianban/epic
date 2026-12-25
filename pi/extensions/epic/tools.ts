import { registerCheckTool } from './verification-check-tool.ts'
import { registerShellValidationTool } from './shell-validation-tool.ts'
import { registerProjectChangesTool, listsGitChanges } from './project-changes.ts'
import * as path from 'node:path'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

const SECRET_PATHS = [
  /(^|[/\\])\.env(?:\.|$)/i,
  /(?:id_rsa|id_ed25519|known_hosts|credentials|token|secret)/i,
  /[/\\]\.ssh([/\\]|$)/i,
]
function isSecretPath(filePath: string): boolean {
  return SECRET_PATHS.some((pattern) => pattern.test(filePath))
}
function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  )
}

export function assertRepositoryPath(
  root: string,
  candidate: string,
  allowPlan = false
): string {
  const resolved = path.resolve(root, candidate)
  if (!isInside(root, resolved))
    throw new Error(`Path is outside repository: ${candidate}`)
  if (isSecretPath(resolved))
    throw new Error(`Access to sensitive path is blocked: ${candidate}`)
  if (
    !allowPlan &&
    resolved.startsWith(path.join(root, '.pi', 'epics'))
  ) {
    throw new Error(`Epic-managed path is protected: ${candidate}`)
  }
  return resolved
}

export function redactSecrets(value: string): string {
  return value
    .replace(
      /(api[_-]?key|token|password|secret)\s*[=:]\s*[^\s,;]+/gi,
      '$1=[REDACTED]'
    )
    .replace(/\b(sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{10,})\b/g, '[REDACTED]')
}

/** Guard extension loaded into each role's child Pi process. */
export default function epicToolGuard(pi: ExtensionAPI): void {
  const root = process.cwd()
  const role = process.env.PI_EPIC_ROLE ?? 'unknown'
  const sourceReview = process.env.PI_EPIC_SOURCE_REVIEW === '1'
  if (!sourceReview) {
    registerShellValidationTool(pi)
    registerCheckTool(pi)
  }
  registerProjectChangesTool(pi, root, process.env.PI_EPIC_TASK_BASELINE)
  pi.on('tool_call', (event) => {
    if (
      sourceReview &&
      ![
        'read',
        'grep',
        'find',
        'ls',
        'inspect_project_changes',
        'submit_source_review',
      ].includes(event.toolName)
    )
      return {
        block: true,
        reason: 'Source review permits only read-only inspection.',
      }
    const input = event.input as Record<string, unknown>
    const candidate = String(input.file_path ?? input.path ?? '')
    if (
      event.toolName === 'read' ||
      event.toolName === 'grep' ||
      event.toolName === 'find' ||
      event.toolName === 'ls'
    ) {
      if (
        sourceReview &&
        /(?:^|[/\\])\.pi[/\\]epics(?:[/\\]|$)/i.test(candidate)
      )
        return {
          block: true,
          reason: 'Previous epic artifacts are excluded from source review.',
        }
      if (candidate && isSecretPath(candidate))
        return {
          block: true,
          reason: 'Epic guard: sensitive paths are blocked.',
        }
    }
    if (event.toolName === 'edit' || event.toolName === 'write') {
      if (role !== 'implementer')
        return { block: true, reason: `${role} is read-only.` }
      if (candidate) {
        try {
          assertRepositoryPath(root, candidate)
        } catch (error) {
          return { block: true, reason: String(error) }
        }
      }
    }
    if (event.toolName === 'bash') {
      const command = String(input.command ?? '')
      if (listsGitChanges(command, false))
        return {
          block: true,
          reason: 'Use inspect_project_changes to list application changes.',
        }
      if (process.env.PI_EPIC_SANDBOX !== '1')
        return {
          block: true,
          reason: `${role} bash requires the OS sandbox.`,
        }
      if (/\.pi[/\\]epics/i.test(command))
        return {
          block: true,
          reason: 'Epic-managed files cannot be changed by an agent.',
        }
    }
  })
}
