import { fileURLToPath } from 'node:url'
import { quoteProcessInvocation } from './execution-sandbox.ts'
import { redactSecrets } from './tools.ts'
import type { AcceptanceEvidence } from './verification-types.ts'

// Open fd 3 *inside* the sandbox. Only stdin/stdout/stderr cross the wrapper.
// Ordinary logs share stderr. The parent bounds the dedicated result pipe.
export function nodeInvocation() {
  const runner = fileURLToPath(
    new URL('./node-check-runner.ts', import.meta.url)
  )
  return (
    'exec ' + quoteProcessInvocation(process.execPath, [runner]) + ' 3>&1 1>&2'
  )
}

export function nodeVerdict(
  code: number | null,
  output: string,
  truncated: boolean
): Pick<AcceptanceEvidence, 'outcome' | 'actual' | 'gap'> {
  const missing = (reason: string) => ({
    outcome: 'inconclusive' as const,
    gap: 'inconclusive' as const,
    actual: 'Node check returned no reliable verdict (' + reason + ').',
  })
  if (code !== 0) return missing('exit ' + (code ?? 'signal'))
  if (truncated) return missing('result exceeded output limit')
  let result
  try {
    result = JSON.parse(output)
  } catch {
    return missing('missing or malformed result')
  }
  if (
    typeof result?.passed !== 'boolean' ||
    typeof result.observation !== 'string' ||
    !result.observation.trim() ||
    JSON.stringify({
      passed: result.passed,
      observation: result.observation,
    }) !== output
  )
    return missing('invalid result')
  return {
    outcome: result.passed ? 'pass' : 'fail',
    actual: redactSecrets(result.observation.trim()),
  }
}
