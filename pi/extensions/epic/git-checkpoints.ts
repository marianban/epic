import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ApplicationChange, EpicDomainState, RecoveryAction } from './types.ts'

const exec = promisify(execFile)
const MANAGED_BEGIN = '# >>> Pi epic managed ignores >>>'
const MANAGED_END = '# <<< Pi epic managed ignores <<<'
const diagnosticPatterns = [
  '.pi/epics/runs/*/agent-runs/',
  '.pi/epics/runs/*/epic.log',
]
const epicArtifactOsPatterns = [
  '.pi/epics/**/.DS_Store',
  '.pi/epics/**/.AppleDouble',
  '.pi/epics/**/.LSOverride',
  '.pi/epics/**/Icon?',
  '.pi/epics/**/._*',
  '.pi/epics/**/Thumbs.db',
  '.pi/epics/**/ehthumbs.db',
  '.pi/epics/**/Desktop.ini',
  '.pi/epics/**/$RECYCLE.BIN/',
  '.pi/epics/**/*~',
  '.pi/epics/**/.fuse_hidden*',
  '.pi/epics/**/.nfs*',
  '.pi/epics/**/.directory',
  '.pi/epics/**/.Trash-*/',
  '.pi/epics/**/.Trash/',
]

async function git(root: string, args: string[]): Promise<string> {
  try {
    // Preserve leading porcelain status columns. They distinguish a tracked
    // modification (` M path`) from the path text itself.
    return String((await exec('git', args, { cwd: root })).stdout).trimEnd()
  } catch (error) {
    const detail = error as { stderr?: string; stdout?: string }
    throw new Error(`git ${args.join(' ')} failed: ${detail.stderr ?? detail.stdout ?? String(error)}`, { cause: error })
  }
}

type TaskDeltaKind = ApplicationChange['kind']

export interface ApplicationWorktreeStatus {
  readonly headSha: string
  readonly changes: readonly ApplicationChange[]
}

export class RecoverableRepositoryError extends Error {
  readonly action: RecoveryAction
  readonly baselineSha: string
  readonly candidateHeadSha: string
  readonly changedPaths: readonly ApplicationChange[]
  readonly requiresRevalidation: boolean
  constructor(
    message: string,
    action: RecoveryAction,
    baselineSha: string,
    candidateHeadSha: string,
    changedPaths: readonly ApplicationChange[],
    requiresRevalidation: boolean
  ) {
    super(message)
    this.name = 'RecoverableRepositoryError'
    this.action = action
    this.baselineSha = baselineSha
    this.candidateHeadSha = candidateHeadSha
    this.changedPaths = changedPaths
    this.requiresRevalidation = requiresRevalidation
  }
}

function managedIgnoreBlock(): string {
  return [MANAGED_BEGIN, '!.pi/', '!.pi/epic.config.json', '!.pi/epic.config.local.json', '!.pi/epics/', '!.pi/epics/**', ...epicArtifactOsPatterns, ...diagnosticPatterns, MANAGED_END].join('\n')
}

/** Add only the engine's own rules before the first checkpoint. */
export async function bootstrapEpicGitignore(root: string): Promise<string> {
  const target = path.join(root, '.gitignore')
  let current = ''
  try { current = await fs.readFile(target, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const block = managedIgnoreBlock()
  const expression = new RegExp(`${MANAGED_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MANAGED_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`)
  const next = expression.test(current) ? current.replace(expression, `${block}\n`) : `${current}${current && !current.endsWith('\n') ? '\n' : ''}${block}\n`
  if (next !== current) await fs.writeFile(target, next, 'utf8')
  return target
}

export async function assertGitPreflight(root: string): Promise<void> {
  if (await git(root, ['rev-parse', '--is-inside-work-tree']) !== 'true')
    throw new Error('Epic checkpoints require an existing Git worktree.')
  const identity = await Promise.all([
    git(root, ['config', '--get', 'user.name']),
    git(root, ['config', '--get', 'user.email']),
  ]).catch((error) => {
    throw new Error('Could not read Git author identity. Check that user.name and user.email are configured.', { cause: error })
  })
  if (identity.some((value) => !value)) throw new Error('Git user.name and user.email must be configured before creating epic checkpoints.')
  const tracked = await git(root, ['ls-files', '--', ...diagnosticPatterns])
  if (tracked) throw new Error(`Diagnostic epic artifacts are already tracked and must be removed from the index before continuing: ${tracked.split('\n').join(', ')}.`)
}

interface PorcelainEntry {
  readonly indexStatus: string
  readonly worktreeStatus: string
  readonly path: string
  readonly otherPath?: string
}

function parsePorcelainStatus(raw: string): PorcelainEntry[] {
  const tokens = raw.split('\0')
  const entries: PorcelainEntry[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token) continue
    if (token.length < 4 || token[2] !== ' ')
      throw new Error(`Unable to parse Git porcelain status entry: ${JSON.stringify(token)}`)
    const indexStatus = token[0]
    const worktreeStatus = token[1]
    const path = token.slice(3)
    const renamed = indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C'
    const otherPath = renamed ? tokens[index + 1] : undefined
    if (renamed && !otherPath)
      throw new Error(`Git reported an incomplete rename/copy status for ${path}.`)
    if (renamed) index += 1
    entries.push({ indexStatus, worktreeStatus, path, ...(otherPath === undefined ? {} : { otherPath }) })
  }
  return entries
}

function applicationPath(filePath: string): boolean {
  return !filePath.startsWith('.pi/')
}

function classifyPorcelainEntry(entry: PorcelainEntry): ApplicationChange[] {
  const statuses = `${entry.indexStatus}${entry.worktreeStatus}`
  const changes: ApplicationChange[] = []
  const add = (filePath: string, kind: TaskDeltaKind): void => {
    if (applicationPath(filePath)) changes.push({ path: filePath, kind })
  }

  if (entry.indexStatus === 'R' || entry.worktreeStatus === 'R') {
    add(entry.otherPath ?? entry.path, 'delete')
    add(entry.path, 'create')
    return changes
  }
  if (entry.indexStatus === 'C' || entry.worktreeStatus === 'C') {
    add(entry.path, 'create')
    return changes
  }
  if (statuses.includes('U'))
    throw new Error(`Unmerged Git state cannot be used for an epic task: ${entry.path}`)
  if (statuses.includes('D')) add(entry.path, 'delete')
  else if (statuses.includes('A') || statuses === '??') add(entry.path, 'create')
  else add(entry.path, 'modify')
  return changes
}

export async function resolveGitCommit(root: string, revision: string): Promise<string> {
  if (!revision.trim()) throw new Error('Git commit revision must not be empty.')
  return git(root, ['rev-parse', '--verify', `${revision}^{commit}`])
}

export async function inspectApplicationWorktree(root: string): Promise<ApplicationWorktreeStatus> {
  const [headSha, rawStatus] = await Promise.all([
    resolveGitCommit(root, 'HEAD'),
    git(root, ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all', '-z']),
  ])
  const changes = parsePorcelainStatus(rawStatus)
    .flatMap(classifyPorcelainEntry)
  const unique = new Map<string, ApplicationChange>()
  for (const change of changes) {
    const previous = unique.get(change.path)
    if (previous?.kind === 'delete' || change.kind === 'delete') unique.set(change.path, { path: change.path, kind: 'delete' })
    else if (previous?.kind === 'create' || change.kind === 'create') unique.set(change.path, { path: change.path, kind: 'create' })
    else unique.set(change.path, change)
  }
  return { headSha, changes: [...unique.values()] }
}

export async function assertCleanWorktree(root: string): Promise<void> {
  const status = await inspectApplicationWorktree(root)
  // The actor snapshot is persisted after each transition. It is engine-owned
  // state, not an application change, and will be included by the next
  // checkpoint. Everything else must be clean before an implementer starts.
  if (status.changes.length) {
    const found = status.changes.map(({ kind, path: filePath }) => `${kind} ${filePath}`)
    throw new Error(`Epic checkpoints require a clean index and worktree. Found: ${found.join(', ')}`)
  }
}

async function isAncestor(root: string, baseline: string, head: string): Promise<boolean> {
  try {
    await exec('git', ['merge-base', '--is-ancestor', baseline, head], { cwd: root })
    return true
  } catch (error) {
    const code = (error as { code?: number }).code
    if (code === 1) return false
    throw error
  }
}

function parseNameStatus(raw: string): ApplicationChange[] {
  const tokens = raw.split('\0').filter(Boolean)
  const changes: ApplicationChange[] = []
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index++] ?? ''
    const first = tokens[index++]
    if (!first) break
    if (status.startsWith('R') || status.startsWith('C')) {
      const second = tokens[index++]
      if (!second) throw new Error('Git returned an incomplete rename/copy delta.')
      if (!first.startsWith('.pi/')) changes.push({ path: first, kind: 'delete' })
      if (!second.startsWith('.pi/')) changes.push({ path: second, kind: 'create' })
      continue
    }
    if (first.startsWith('.pi/')) continue
    changes.push({
      path: first,
      kind: status.startsWith('A')
        ? 'create'
        : status.startsWith('D')
          ? 'delete'
          : 'modify',
    })
  }
  return changes
}

export async function inspectTaskChanges(
  root: string,
  baselineSha: string
): Promise<{ headSha: string; descendant: boolean; changes: ApplicationChange[] }> {
  const baseline = await resolveGitCommit(root, baselineSha)
  const status = await inspectApplicationWorktree(root)
  const descendant = await isAncestor(root, baseline, status.headSha)
  const tracked = parseNameStatus(
    await git(root, [
      'diff',
      '--name-status',
      '-z',
      baseline,
      '--',
      '.',
      ':(exclude).pi/**',
    ])
  )
  const merged = new Map<string, ApplicationChange>()
  for (const change of [...tracked, ...status.changes]) merged.set(change.path, change)
  return { headSha: status.headSha, descendant, changes: [...merged.values()] }
}

async function inspectCommittedApplicationChanges(
  root: string,
  baseline: string,
  head: string
): Promise<ApplicationChange[]> {
  return parseNameStatus(await git(root, [
    'diff', '--name-status', '-z', `${baseline}..${head}`, '--', '.',
    ':(exclude).pi/**',
  ]))
}

export async function validateTaskDelta(root: string, baselineSha: string, approvedHeadSha?: string): Promise<string[]> {
  const resolvedBaseline = await resolveGitCommit(root, baselineSha)
  const status = await inspectTaskChanges(root, resolvedBaseline)
  if (status.headSha !== resolvedBaseline && status.headSha !== approvedHeadSha) {
    const committedChanges = status.descendant
      ? await inspectCommittedApplicationChanges(root, resolvedBaseline, status.headSha)
      : status.changes
    throw new RecoverableRepositoryError(
      status.descendant
        ? `HEAD moved from task baseline ${resolvedBaseline} to ${status.headSha}. Approval is required before continuing.`
        : `HEAD ${status.headSha} is not a descendant of task baseline ${resolvedBaseline}. Restore a descendant HEAD before retrying.`,
      status.descendant && committedChanges.length === 0
        ? 'adopt-head'
        : status.descendant
          ? 'adopt-and-revalidate'
          : 'retry',
      resolvedBaseline,
      status.headSha,
      committedChanges,
      committedChanges.length > 0
    )
  }
  if (approvedHeadSha && status.headSha !== approvedHeadSha) {
    throw new RecoverableRepositoryError(
      `HEAD changed after approval from ${approvedHeadSha} to ${status.headSha}. Review the new repository state before continuing.`,
      'retry', resolvedBaseline, status.headSha, status.changes, true
    )
  }
  const rootReal = await fs.realpath(root)
  for (const change of status.changes) {
    const file = change.path
    const real = path.resolve(root, file)
    let existing = real
    while (true) {
      try {
        const resolved = await fs.realpath(existing)
        if (resolved !== rootReal && !resolved.startsWith(`${rootReal}${path.sep}`)) throw new Error(`Task path escapes repository through symlink: ${file}`)
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        const parent = path.dirname(existing)
        if (parent === existing) throw error
        existing = parent
      }
    }
  }
  return status.changes.map(({ path: file }) => file)
}

export async function createCheckpoint(root: string, state: EpicDomainState, kind: 'plan' | 'task', ordinal: number, applicationPaths: readonly string[]): Promise<{ sha: string; tag: string }> {
  await assertGitPreflight(root)
  const allowlist = [
    ...applicationPaths,
    ...(kind === 'plan' ? ['.gitignore'] : []),
    '.pi/epic.config.json', '.pi/epic.config.local.json', '.pi/epics/active.json', `.pi/epics/runs/${state.epicId}`,
  ]
  const existing = await Promise.all(allowlist.map(async (file) => { try { await fs.lstat(path.join(root, file)); return file } catch { return undefined } }))
  const files = existing.filter((file): file is string => Boolean(file))
  if (files.length) await git(root, ['add', '--', ...files])
  const staged = await git(root, ['diff', '--cached', '--name-only'])
  const invalid = staged.split('\n').filter(Boolean).filter((file) => !files.some((allowed) => file === allowed || file.startsWith(`${allowed}/`)) || diagnosticPatterns.some((pattern) => pattern.includes('agent-runs') ? file.includes('/agent-runs/') : file.endsWith('/epic.log')))
  if (invalid.length) throw new Error(`Checkpoint staging contains unexpected or diagnostic paths: ${invalid.join(', ')}`)
  if (staged) await git(root, ['commit', '--no-verify', '-m', `pi(epic): checkpoint ${kind} ${ordinal}\n\nEpic-Id: ${state.epicId}\nEpic-Task: ${ordinal}`])
  const sha = await git(root, ['rev-parse', '--short', 'HEAD'])
  const tag = kind === 'plan' ? `pi-epic/${state.epicId}/plan/${sha}` : `pi-epic/${state.epicId}/task-${ordinal}-${state.tasks?.[ordinal - 1]?.id ?? 'unknown'}/${sha}`
  await git(root, ['tag', tag])
  return { sha, tag }
}
