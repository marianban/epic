import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  inspectApplicationWorktree,
  inspectTaskChanges,
} from './git-checkpoints.ts'

// Recognize common shell and literal argv forms, including execFileSync("git", ["status"]).
// This is planner feedback, not a security boundary for arbitrary programs.
export function listsGitChanges(command: string, generated: boolean): boolean {
  const tokens = command.replace(/["'\x60,\\[\]]+/g, ' ')
  const words = tokens.split(/\s+/)
  for (let i = 0; i < words.length; i++) {
    if (!/(?:^|[/;(=])git$/i.test(words[i])) continue
    let j = i + 1
    while (words[j]?.startsWith('-')) {
      j += ['-C', '-c', '--git-dir', '--work-tree'].includes(words[j]) ? 2 : 1
    }
    const subcommand = words[j]?.split(/[;&|)]/, 1)[0]
    if (
      [
        'status',
        'ls-files',
        'diff-index',
        'diff-files',
        'diff-tree',
        'whatchanged',
      ].includes(subcommand)
    )
      return true
    if (subcommand !== 'diff') continue
    const args = words
      .slice(j + 1)
      .join(' ')
      .split(/[;&|]/, 1)[0]
    if (
      /--(?:name-only|name-status|raw|numstat|stat|shortstat|summary|quiet|exit-code)\b/.test(
        args
      )
    )
      return true
    if (generated && !/--check\b/.test(args)) return true
  }
  return false
}

export async function inspectProjectChanges(
  root: string,
  baseline: string | undefined
) {
  if (baseline === undefined) return inspectApplicationWorktree(root)
  const { headSha, descendant, changes } = await inspectTaskChanges(
    root,
    baseline
  )
  if (!descendant)
    throw new Error('HEAD is not a descendant of the task baseline.')
  return { baseline, headSha, changes }
}

export function registerProjectChangesTool(
  pi: ExtensionAPI,
  root: string,
  baseline: string | undefined
) {
  pi.registerTool({
    name: 'inspect_project_changes',
    label: 'Inspect project changes',
    description:
      'List application paths and create, modify or delete operations since the task baseline (working tree against HEAD before a task). Includes staged, unstaged and individual untracked files. Excludes .pi/. Read-only.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      const details = await inspectProjectChanges(root, baseline)
      return {
        content: [{ type: 'text', text: JSON.stringify(details) }],
        details,
      }
    },
  })
}
