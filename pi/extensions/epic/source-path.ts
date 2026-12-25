import { isSafeRepairPath } from './review-paths.ts'
import { assertRepositoryPath } from './tools.ts'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { relative } from 'node:path'

export function safeSourcePath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !isSafeRepairPath(value.toLowerCase()) ||
    /[*?\r\n]/.test(value)
  )
    return false
  try {
    assertRepositoryPath('/', value)
    return true
  } catch {
    return false
  }
}

export interface SourceRange {
  path: string
  startLine: number
  endLine: number
}

export type BoundSourceRange = ReturnType<typeof bindSourceRange>

export function bindSourceRange(root: string, range: SourceRange) {
  const { path, startLine, endLine } = range
  if (!safeSourcePath(path)) throw new Error('Unsafe source path: ' + path)
  const base = realpathSync(root)
  const file = realpathSync(assertRepositoryPath(base, path))
  assertRepositoryPath(base, file)
  const resolvedPath = relative(base, file)
  if (!safeSourcePath(resolvedPath) || !statSync(file).isFile())
    throw new Error('Expected a regular application source file: ' + path)
  const content = readFileSync(file)
  const source = new TextDecoder('utf-8', { fatal: true }).decode(content)
  const lines = source.split(/\r\n?|\n/)
  const count = lines.length - Number(lines.at(-1) === '')
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine > count
  )
    throw new Error(
      'Invalid source line range for ' + path + ' (' + count + ' lines).'
    )
  return {
    path,
    startLine,
    endLine,
    resolvedPath,
    digest: createHash('sha256').update(content).digest('hex'),
  }
}
