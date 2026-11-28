import * as fs from 'node:fs/promises'
import * as path from 'node:path'

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

export async function packageInstallCommand(
  root: string
): Promise<string> {
  if (await exists(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm install'
  if (await exists(path.join(root, 'yarn.lock'))) return 'yarn install'
  if (await exists(path.join(root, 'package-lock.json'))) return 'npm ci'
  return 'npm install'
}
