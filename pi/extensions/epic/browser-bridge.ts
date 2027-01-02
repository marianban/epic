import type { FindingJudgment } from './browser-findings.ts'
import { BrowserValidationError } from './browser-validation.ts'
import { currentBrowserProbes, collectMeasurements, type BrowserJudgment } from './browser-measurements.ts'
import { browserActionOperation } from './browser-action.ts'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { concludeBrowserProbe } from './browser-conclusion.ts'
import { browserProbeResponse } from './browser-image-transport.ts'
import { extractProbeVideoFrames } from './browser-video.ts'
import type {
  BrowserProbe,
  BrowserProbeLimits,
} from './browser-evidence-types.ts'
import type { BrowserExecution } from './browser-execution.ts'
import type {
  VerificationPlan,
  BrowserStep,
  AcceptanceEvidence,
} from './verification-types.ts'

export async function openBrowserBridge(
  scope: BrowserExecution,
  plan: VerificationPlan,
  options: {
    invocationId: string
    probes: BrowserProbe[]
    persistConclusion: (result: AcceptanceEvidence) => Promise<void>
    limits: BrowserProbeLimits
  }
): Promise<{
  url: string
  token: string
  evidence: AcceptanceEvidence[]
  close(): Promise<void>
}> {
  const token = randomBytes(32).toString('hex')
  const evidence: AcceptanceEvidence[] = []
  let active: { controller: AbortController; done: Promise<void> } | undefined
  let closing = false
  const server = createServer(async (request, response) => {
    if (
      request.method !== 'POST' ||
      !['/scenario', '/frames', '/conclude'].includes(request.url ?? '') ||
      request.headers.authorization !== `Bearer ${token}`
    ) {
      response.writeHead(403).end()
      return
    }
    if (closing || active) {
      response.writeHead(409).end('Browser operation already active.')
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let finish!: () => void
    active = { controller, done: new Promise<void>(resolve => { finish = resolve }) }
    const disconnect = () => {
      if (!response.writableFinished)
        controller.abort(new Error('Browser client disconnected.'))
    }
    response.once('close', disconnect)
    try {
      let body = ''
      for await (const chunk of request) {
        body += String(chunk)
        if (body.length > 64_000) throw new Error('Browser request too large.')
      }
      const input = JSON.parse(body) as {
        obligationId: string
        steps: BrowserStep[]
        conclusion?: BrowserJudgment | FindingJudgment
        probeId?: string
        offsetsMs?: unknown
      }
      const obligation = plan.obligations.find(
        (o) => o.id === input.obligationId && o.method === 'agent_browser'
      )
      if (!obligation) {
        const ids = plan.obligations.filter(o => o.method === 'agent_browser').map(o => o.id)
        throw new Error(`Unknown browser obligation ${input.obligationId}. Use an obligationId from ${JSON.stringify(ids)}.`)
      }
      signal.throwIfAborted()
      scope.input.operation.remainingMs()
      if (request.url === '/conclude') {
        if (
          !input.conclusion ||
          input.conclusion.obligationId !== obligation.id
        )
          throw new Error('Conclusion must identify the requested obligation.')
        const result = await concludeBrowserProbe({
          conclusion: input.conclusion,
          obligation,
          probes: options.probes,
          invocationId: options.invocationId,
          identity: scope.input.identity,
          attempt: scope.input.attempt,
          artifactRoot: scope.input.artifactRoot,
          nowMs: scope.input.nowMs,
        })
        signal.throwIfAborted()
        await options.persistConclusion(result)
        const prior = evidence.findIndex(
          (e) => e.obligationId === result.obligationId
        )
        if (prior >= 0) evidence.splice(prior, 1)
        evidence.push(result)
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(result))
      } else if (request.url === '/frames') {
        const probe = options.probes.find(p =>
          p.id === input.probeId &&
          p.obligationId === obligation.id &&
          p.invocationId === options.invocationId &&
          p.identity === scope.input.identity &&
          p.attempt === scope.input.attempt
        )
        if (!probe) throw new Error('Recording must come from this obligation and invocation.')
        const images = await extractProbeVideoFrames({
          browser: scope.browser, probe, offsetsMs: input.offsetsMs,
          artifactRoot: scope.input.artifactRoot,
          operation: browserActionOperation(scope.input.operation, signal, options.limits.actionTimeoutMs),
          maxFrames: options.limits.maxFrames,
        })
        signal.throwIfAborted()
        probe.images.push(...images)
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(await browserProbeResponse(probe, images)))
      } else {
        const probe = await scope.probe(
          obligation,
          input.steps,
          options.invocationId,
          options.limits,
          signal
        )
        signal.throwIfAborted()
        options.probes.push(probe)
        const current = currentBrowserProbes(options.probes, obligation, {
          invocationId: options.invocationId, identity: scope.input.identity, attempt: scope.input.attempt,
        })
        const { coverage } = collectMeasurements(obligation, current)
        // A new probe invalidates a prior conclusion for this obligation until explicitly concluded again.
        const prior = evidence.findIndex(
          (e) => e.obligationId === obligation.id
        )
        if (prior >= 0) evidence.splice(prior, 1)
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ...await browserProbeResponse(probe, probe.images), coverage, requiredKeys: obligation.specification?.evidence }))
      }
    } catch (error) {
      if (response.destroyed) return
      if (error instanceof BrowserValidationError) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(
          JSON.stringify({ accepted: false, issues: error.issues })
        )
        return
      }
      response.writeHead(400).end(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        })
      )
    } finally {
      response.off('close', disconnect)
      active = undefined
      finish()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Browser bridge has no loopback address.')
  return {
    url: `http://127.0.0.1:${address.port}/scenario`,
    token,
    evidence,
    async close() {
      closing = true
      const pending = active
      pending?.controller.abort(new Error('Browser bridge closed.'))
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
      await Promise.all([closed, pending?.done])
    },
  }
}
