import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type {
  VerificationObligation,
  VerificationOperation,
  AcceptanceEvidence,
} from './verification-types.ts'
import { redactSecrets } from './tools.ts'
import { commandVerdict } from './verification-command-verdict.ts'
import { runVerificationProcess } from './verification-process.ts'
import { nodeInvocation, nodeVerdict } from './verification-node.ts'
import { executionIssues, executionText } from './verification-execution.ts'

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
  const check = obligation.execution
  if (!check || !executionText(check).trim())
    throw new Error('Acceptance check must be a non-empty string.')
  const [issue] = executionIssues(check, 'execution', true)
  if (issue) throw new Error(issue.message)
  const node = check.kind === 'node'
  const command = node ? nodeInvocation() : check.command
  const execution = await runVerificationProcess(
    root,
    command,
    node ? check.source : '',
    operation,
    maxOutputBytes,
    mode
  )
  const result: AcceptanceEvidence = {
    obligationId: obligation.id,
    criterionId: obligation.criterionId,
    expected: obligation.expected,
    ...(node ? nodeVerdict : commandVerdict)(
      execution.code,
      execution.stdout,
      execution.truncated
    ),
    method: obligation.method,
    executionKind: check.kind,
    artifacts: [],
    identity,
    attempt,
    reproduction: node
      ? 'Run the saved Node source from repository root with fs and path via ' +
        command +
        ' (source on stdin)'
      : redactSecrets(command),
  }
  if (result.outcome === 'inconclusive' && node &&
      /^\{"accessError":"(?:EACCES|EPERM)"\}$/.test(execution.stdout))
    result.gap = 'blocked'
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
        execution: node
          ? { kind: check.kind, source: redactSecrets(check.source) }
          : { ...check, command: redactSecrets(check.command) },
        cwd: root,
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
