import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { taskHandoffPath } from './artifact-paths.ts'
import type { EpicDomainState } from './types.ts'

export interface HandoffMetadata {
  formatVersion: 1
  epicId: string
  taskId: string
  ordinal: number
  reportId: string
  identity: string
  inputHash: string
  contentHash: string
}

export interface StoredHandoff {
  markdown: string
  metadata: HandoffMetadata
}

export function handoffHash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function validateHandoffMarkdown(output: string): string {
  const markdown = output.replace(/\r\n/g, '\n').trim()
  if (!markdown.startsWith('# Project Handoff\n'))
    throw new Error("Handoff must begin with '# Project Handoff'.")
  if (markdown.includes('<!-- epic-handoff:'))
    throw new Error('Handoff writer must not supply runtime metadata.')
  for (const heading of [
    'Current functionality',
    'Architecture',
    'Invariants',
  ]) {
    const sections = [
      ...markdown.matchAll(new RegExp(`^## ${heading}\\r?$`, 'gm')),
    ]
    const match = sections[0]
    if (sections.length !== 1 || match?.index === undefined)
      throw new Error(`Handoff requires exactly one '${heading}' section.`)
    const section = markdown
      .slice(match.index + match[0].length)
      .split(/^#{1,2} /m)[0]
      .trim()
    if (!section || !/[^\s#*-]/.test(section))
      throw new Error(`Handoff '${heading}' section must not be empty.`)
  }
  return `${markdown}\n`
}

export async function readTaskHandoff(
  state: EpicDomainState,
  taskIndex: number
): Promise<StoredHandoff | undefined> {
  const file = taskHandoffPath(state, taskIndex)
  let content: string
  try {
    content = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const match = content.match(/^<!-- epic-handoff: (.+) -->\n/)
    if (!match) throw new Error('Runtime metadata is missing.')
    const metadata: HandoffMetadata = JSON.parse(match[1])
    if (
      !metadata ||
      metadata.formatVersion !== 1 ||
      metadata.epicId !== state.epicId ||
      metadata.taskId !== state.tasks?.[taskIndex]?.id ||
      metadata.ordinal !== taskIndex + 1 ||
      typeof metadata.reportId !== 'string' ||
      !metadata.reportId ||
      typeof metadata.identity !== 'string' ||
      !metadata.identity ||
      !/^[a-f0-9]{64}$/.test(metadata.inputHash) ||
      !/^[a-f0-9]{64}$/.test(metadata.contentHash)
    )
      throw new Error('Runtime metadata does not match this task.')
    const markdown = validateHandoffMarkdown(content.slice(match[0].length))
    if (handoffHash(markdown) !== metadata.contentHash)
      throw new Error('Content does not match its recorded hash.')
    return { markdown, metadata }
  } catch (error) {
    throw new Error(
      `Invalid task handoff at ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
}

export async function previousTaskHandoff(
  state: EpicDomainState
): Promise<StoredHandoff | undefined> {
  if (state.currentTaskIndex === 0) return undefined
  const previous = await readTaskHandoff(state, state.currentTaskIndex - 1)
  if (!previous)
    throw new Error(
      `Epic ${state.epicId} is incompatible with cumulative task handoffs: required predecessor ${taskHandoffPath(state, state.currentTaskIndex - 1)} is missing. No compatibility migration or backfill was applied.`
    )
  return previous
}

export async function writeTaskHandoff(
  state: EpicDomainState,
  handoff: StoredHandoff
): Promise<string> {
  const file = taskHandoffPath(state, state.currentTaskIndex)
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  await fs.mkdir(path.dirname(file), { recursive: true })
  try {
    await fs.writeFile(
      temporary,
      `<!-- epic-handoff: ${JSON.stringify(handoff.metadata)} -->\n${handoff.markdown}`,
      'utf8'
    )
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
  return file
}
