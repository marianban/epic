import { redactSecrets } from './tools.ts'
import type { AcceptanceEvidence } from './verification-types.ts'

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
