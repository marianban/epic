import { spawnSync } from 'node:child_process'

// Use the same interpreter as the check runners. Never inherit shell startup hooks.
export function shellSyntaxError(
  command: string,
  timeoutMs: number
): string | undefined {
  if (!command.trim()) return 'Expected a non-empty shell command.'
  if (command.includes('\0')) return 'Shell commands cannot contain NUL bytes.'
  const result = spawnSync('/bin/sh', ['-n'], {
    input: command,
    encoding: 'utf8',
    env: { LC_ALL: 'C' },
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
  })
  if (result.error) throw result.error
  if (result.status === null)
    throw new Error(`Shell syntax validation interrupted by ${result.signal}.`)
  if (result.status !== 0)
    return (
      result.stderr.trim().split('\n')[0].slice(0, 512) ||
      `Shell syntax check failed with exit code ${result.status}.`
    )
}

export const shellSyntaxTimeoutMs = 2_000
