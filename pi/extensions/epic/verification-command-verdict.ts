import { listsGitChanges } from './project-changes.ts'
import { redactSecrets } from './tools.ts'
import type {
  AcceptanceEvidence,
  VerificationObligation,
} from './verification-types.ts'

export const commandInstructions = `Write expected as a plain-language observable result independent of the command. Use it and the frozen criterion as the assertion. Use validate_shell_command to check shell syntax before submission, batching commands by obligation ID. Check escaping after JSON and shell decoding. In JavaScript regex literals use a single backslash for whitespace (\\s), not a literal backslash followed by s. Set commandProtocol to "verdict-v1" for every command. After evaluating the assertion, emit exactly one JSON object on stdout with outcome "pass" (exit 0) or "fail" (exit 10) and a nonempty observation describing what was measured. Send diagnostics to stderr. On execution errors emit no verdict. Never convert exceptions or arbitrary nonzero exits to assertion failures.`

export function assertCommandProtocol(
  obligation: VerificationObligation
): void {
  if (obligation.command && listsGitChanges(obligation.command, true))
    throw new Error('Incompatible Git change command for ' + obligation.id + '. A new verification plan using project_changes is required. No migration was applied.')
  if (
    obligation.command !== undefined &&
    obligation.commandProtocol !== 'verdict-v1'
  )
    throw new Error(
      `Incompatible acceptance command for ${obligation.id}. Expected commandProtocol verdict-v1. No migration was applied.`
    )
}

export function commandVerdict(
  code: number | null,
  stdout: string,
  truncated: boolean
): Pick<AcceptanceEvidence, 'outcome' | 'actual' | 'gap'> {
  const missing = (reason: string) => ({
    outcome: 'inconclusive' as const,
    gap: 'inconclusive' as const,
    actual: `Verification command returned no reliable verdict (${reason}, exit ${code ?? 'signal'}).`,
  })
  if (truncated) return missing('stdout truncated')
  if (!stdout.trim()) return missing('empty stdout')
  let value
  try {
    value = JSON.parse(stdout)
  } catch {
    return missing('invalid JSON')
  }
  if (
    !value ||
    !['pass', 'fail'].includes(value.outcome) ||
    typeof value.observation !== 'string' ||
    !value.observation.trim() ||
    Object.keys(value).length !== 2
  )
    return missing('invalid verdict')
  if (code !== (value.outcome === 'pass' ? 0 : 10))
    return missing('contradictory exit code')
  return {
    outcome: value.outcome,
    actual: redactSecrets(value.observation.trim()),
  }
}
