import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export const ledgerVersion = 5
export class IncompatibleLedgerError extends Error {}
export function assertLedgerVersion(
  file: string,
  value: { formatVersion?: unknown } | null
) {
  if (value?.formatVersion !== ledgerVersion)
    throw new IncompatibleLedgerError(
      `Incompatible task verification ledger format: ${String(value?.formatVersion)}; required ${ledgerVersion} at ${file}. No migration was applied.`
    )
}

export async function checkRunLedgers(directory: string) {
  const files = await fs
    .readdir(directory)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
  for (const name of files.filter((name) =>
    /^task-\d+-verification\.json$/.test(name)
  )) {
    const file = path.join(directory, name)
    assertLedgerVersion(file, JSON.parse(await fs.readFile(file, 'utf8')))
  }
}
