import { redactSecrets } from './tools.ts'
import type { AcceptanceEvidence } from './verification-types.ts'

export const commandInstructions = `Write expected as a plain-language observable result independent of the check. Prefer execution {kind:"node",source} for deterministic facts. Supply an async function body with fs (node:fs), path (node:path), repository cwd, await and dynamic import() for Node built-ins. No static imports or require. Return exactly {passed:boolean,observation:nonblankString}. Return passed:false (shell fail with exit 10) for expected negative conditions including missing required files (catch ENOENT only for the required path), malformed deliverables and incorrect contents. Report the path and observed mismatch. Throw on unexpected measurement errors including access failures. Only for shell features use execution {kind:"shell",command,commandProtocol:"verdict-v1"}. Emit one stdout JSON object with outcome "pass" (exit 0) or "fail" (exit 10) and nonempty observation. Send diagnostics to stderr. On execution errors emit no verdict. Use validate_verification_checks with checks [{id,execution}] before submission. validate_shell_command also parses shell syntax.`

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
