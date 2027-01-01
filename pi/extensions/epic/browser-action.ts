import type { BrowserContext } from 'playwright-core'
import type { VerificationOperation } from './verification-types.ts'

export function browserActionOperation(
  task: VerificationOperation,
  request: AbortSignal,
  timeoutMs: number
): VerificationOperation {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new Error('Browser action timeout must be a positive integer.')
  const signal = AbortSignal.any([task.signal, request])
  return {
    signal,
    remainingMs() {
      signal.throwIfAborted()
      return Math.min(timeoutMs, task.remainingMs())
    },
  }
}

// Playwright page evaluations have no AbortSignal. Interrupt them by closing
// only the request's context, keeping the shared browser available for retries.
export function ownBrowserContext(context: BrowserContext, signal: AbortSignal) {
  let closing: Promise<void> | undefined
  const close = () => (closing ??= context.close())
  const interrupt = () => {
    // Cleanup below awaits the same promise and reports any failure.
    void close().catch(() => undefined)
  }
  signal.addEventListener('abort', interrupt, { once: true })
  if (signal.aborted) interrupt()
  return async () => {
    signal.removeEventListener('abort', interrupt)
    await close()
  }
}
