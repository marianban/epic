import { spawn } from 'node:child_process'
import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type {
  VerificationObligation,
  VerificationOperation,
  AcceptanceEvidence,
} from './verification-types.ts'
import { redactSecrets } from './tools.ts'
import {
  assertCommandProtocol,
  commandVerdict,
} from './verification-command-verdict.ts'
import {
  wrapReadOnlyCommand,
  wrapSandboxedInvocation,
} from './execution-sandbox.ts'

export async function verifyCommand(
  obligation: VerificationObligation,
  root: string,
  artifactRoot: string,
  identity: string,
  attempt: number,
  operation: VerificationOperation,
  maxOutputBytes: number,
  mode: 'planned' | 'corrected'
): Promise<AcceptanceEvidence> {
  const command = obligation.command
  if (!command?.trim())
    throw new Error('Acceptance command must be a non-empty string.')
  operation.signal.throwIfAborted()
  assertCommandProtocol(obligation)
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
  operation.remainingMs()
  const execution = await new Promise<{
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
    }, operation.remainingMs())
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
  const result: AcceptanceEvidence = {
    obligationId: obligation.id,
    criterionId: obligation.criterionId,
    expected: obligation.expected,
    ...commandVerdict(execution.code, execution.stdout, execution.truncated),
    method: obligation.method,
    artifacts: [],
    identity,
    attempt,
    reproduction: command,
  }
  if (result.outcome === 'inconclusive')
    result.actual += [execution.stderr, redactSecrets(execution.stdout)]
      .filter(Boolean)
      .map((s) => '\n' + s)
      .join('')
  const artifact = path.join(artifactRoot, `${randomUUID()}-command.json`)
  await fs.writeFile(
    artifact,
    JSON.stringify(
      {
        ...result,
        command,
        exitCode: execution.code,
        stdout: redactSecrets(execution.stdout),
        stderr: execution.stderr,
        stdoutTruncated: execution.truncated,
      },
      null,
      2
    ),
    { flag: 'wx' }
  )
  result.artifacts.push(artifact)
  return result
}
