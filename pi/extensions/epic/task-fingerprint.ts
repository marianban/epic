import { execFile, spawn } from 'node:child_process'
import { createHash, type Hash } from 'node:crypto'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** Stream raw Git output so content is neither truncated nor redacted. */
function hashGitDiff(
  root: string,
  args: string[],
  hash: Hash,
  allowedExitCodes: readonly number[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => hash.update(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2_000)
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code !== null && allowedExitCodes.includes(code)) resolve()
      else reject(new Error(`Unable to fingerprint task changes: git exited ${code ?? signal}. ${stderr}`))
    })
  })
}

export async function taskContentFingerprint(
  repositoryRoot: string,
  baselineSha: string
): Promise<string> {
  const hash = createHash('sha256')
  await hashGitDiff(repositoryRoot, [
    'diff', '--no-ext-diff', '--no-textconv', '--binary', '--full-index',
    baselineSha, '--', '.', ':(exclude).pi/**',
  ], hash, [0])
  const { stdout } = await exec('git', [
    'ls-files', '--others', '--exclude-standard', '-z', '--', '.', ':(exclude).pi/**',
  ], { cwd: repositoryRoot })
  for (const file of stdout.split('\0').filter(Boolean).sort()) {
    await hashGitDiff(repositoryRoot, [
      'diff', '--no-ext-diff', '--no-textconv', '--binary', '--full-index',
      '--no-index', '--', '/dev/null', file,
    ], hash, [0, 1])
  }
  return hash.digest('hex')
}
