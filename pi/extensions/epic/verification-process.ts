import { spawn } from 'node:child_process'
import type { VerificationOperation } from './verification-types.ts'
import { redactSecrets } from './tools.ts'
import {
  wrapReadOnlyCommand,
  wrapSandboxedInvocation,
} from './execution-sandbox.ts'

export async function runVerificationProcess(
  root: string,
  command: string,
  stdin: string,
  operation: VerificationOperation,
  maxOutputBytes: number,
  mode: 'planned' | 'corrected'
) {
  operation.signal.throwIfAborted()
  const sandboxedInvocation =
    mode === 'corrected'
      ? await wrapReadOnlyCommand(root, command, operation.signal)
      : await wrapSandboxedInvocation(
          root,
          '/bin/sh',
          ['-c', command],
          operation.signal
        )
  operation.signal.throwIfAborted()
  const remainingMs = operation.remainingMs()
  return new Promise<{
    code: number | null
    stdout: string
    stderr: string
    truncated: boolean
  }>((resolve, reject) => {
    const child = spawn('/bin/bash', ['-c', sandboxedInvocation], {
      cwd: root,
      detached: process.platform !== 'win32',
      env: { ...process.env, CI: '1' },
    })
    child.stdin.on('error', (error) => {
      terminate()
      reject(error)
    })
    child.stdin.end(stdin)
    let stdout = Buffer.alloc(0)
    let stderr = Buffer.alloc(0)
    let truncated = false
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length + chunk.length > maxOutputBytes) truncated = true
      stdout = Buffer.concat([stdout, chunk]).subarray(-maxOutputBytes)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-maxOutputBytes)
    })
    const terminate = () => {
      try {
        if (process.platform !== 'win32' && child.pid)
          process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(error)
      }
    }
    const abort = () => {
      terminate()
      reject(operation.signal.reason)
    }
    const timer = setTimeout(() => {
      terminate()
      reject(new Error('Verification command exhausted the remaining time.'))
    }, remainingMs)
    operation.signal.addEventListener('abort', abort, { once: true })
    const cleanup = () => {
      clearTimeout(timer)
      operation.signal.removeEventListener('abort', abort)
    }
    child.on('error', (error) => {
      cleanup()
      reject(error)
    })
    child.on('close', (code) => {
      cleanup()
      resolve({
        code,
        stdout: stdout.toString(),
        stderr: redactSecrets(stderr.toString()),
        truncated,
      })
    })
  })
}
