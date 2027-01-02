import { BrowserReferences } from './browser-references.ts'
import { probeOutput } from './browser-tool-output.ts'
import type { FindingJudgment } from './browser-findings.ts'
import type { AcceptanceEvidence } from './verification-types.ts'
import type { BrowserProbeResponse } from './browser-evidence-types.ts'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { conclusionTools } from './browser-conclusion-tools.ts'

/** Loaded only into the verifier subprocess; the parent retains resource ownership. */
export default function verifierTools(pi: ExtensionAPI): void {
  const url = process.env.PI_EPIC_BROWSER_URL
  const token = process.env.PI_EPIC_BROWSER_TOKEN
  if (!url || !token)
    throw new Error(
      'Verifier browser tools require an explicit runtime bridge.'
    )
  const refs = new BrowserReferences()
  const checkVision = (model: { input: readonly string[] } | undefined) => {
    if (!model || !model.input.includes('image'))
      throw new Error(
        'Browser verification requires a known image-capable verifier model. Configure agents.verifier provider/model; no model substitution was applied.'
      )
  }
  const request = async (
    endpoint: string,
    parameters: unknown,
    signal: AbortSignal | undefined
  ) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(parameters),
      signal,
    }).catch((error: unknown) => {
      if (error instanceof Error && error.cause instanceof Error)
        throw new Error(`Browser bridge: ${error.message}: ${error.cause.message}`, { cause: error })
      throw error
    })
    if (!response.ok) {
      const body = await response.text()
      // Keep the entire issue list machine-readable in the failed tool result.
      if (response.status === 400 && response.headers.get('content-type') === 'application/json')
        throw new Error(refs.feedback(body))
      throw new Error(`Browser verification failed: ${body}`)
    }
    return response.json() as Promise<unknown>
  }
  pi.registerTool({
    name: 'browser_verify',
    executionMode: 'sequential',
    label: 'Verify browser behavior',
    description:
      'Run a probe on a FRESH isolated page; all page state is lost after this call. Repeat setup on every new probe. Text selectors only match DOM text. For text drawn inside a canvas, locate the canvas and inspect a capture. Choose steps freely to measure the approved expectation. Returns a short probeId, observations and labelled images. Use their id fields verbatim as evidence IDs for this obligation. This tool does NOT establish a pass. Name measurements on observe and playwright steps so browser_conclude can cite them automatically. Actions: click/press/text/visible (selector,value), pointer(x,y), mouse_down/mouse_up(button: left/middle/right), click_at(x,y,button), hold(keys,durationMs, at most 10000), resize(width,height), playwright(code), key_down/key_up(key), wait(durationMs, at most 10000), observe/inspect/fixture(expression), capture(count,intervalMs,optional selector). Mouse coordinates are viewport CSS pixels. hold presses keys together and releases them afterward, including on failure/cancellation; use separate key_down/key_up steps to capture while keys remain held. Capture at chosen points; at most 12 frames and 10000ms total sequence intervals per call. Fixture results cannot prove behavior. inspect must return true but inspect:true and visibility alone cannot prove the expectation. Prefer observe for arbitrary JSON measurements. resize changes the actual viewport and records before/after dimensions; do not use window.resizeTo. playwright runs an async JavaScript body with page (runtime-owned Playwright Page) and timeoutMs (remaining budget); use it when no predefined action fits, await all work, and return JSON-serializable measurements. Its return is an observation, never an automatic pass. Use capture for image evidence. Do not create or close pages/contexts/browsers or start a server. For motion, capture or measure at least twice within this call. Add measurement:{caseId,target,targetIdentity,keys:[...]} using exact specification evidence keys. Omit caseId without a specification. Return an object with those keys or one scalar for a single key. Check coverage for missing or ambiguous keys.',
    parameters: {
      type: 'object',
      properties: {
        obligationId: { type: 'string' },
        steps: { type: 'array', items: {}, minItems: 1, maxItems: 100 },
      },
      required: ['obligationId', 'steps'],
      additionalProperties: false,
    },
    async execute(_id, parameters, signal, _update, ctx) {
      checkVision(ctx.model)
      const result = (await request(
        url,
        parameters,
        signal
      )) as BrowserProbeResponse
      return probeOutput(result, refs, 'probe')
    },
  })
  pi.registerTool({
    name: 'browser_video_frames',
    executionMode: 'sequential',
    label: 'Extract screenshots from browser recording',
    description:
      'Extract PNG screenshots from the existing browser_verify WebM for this obligation, without replaying the probe. Use the probe video durationMs and approximate stepTimings to choose up to 12 distinct offsetsMs from the start, each less than durationMs. Request a broad sample, then refine around the event using the same short probeId returned by browser_verify. The returned images are sorted by video offset and have citable evidence IDs. The video and offsets are available to human reviewers.',
    parameters: {
      type: 'object',
      properties: {
        obligationId: { type: 'string' },
        probeId: { type: 'string' },
        offsetsMs: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1, maxItems: 12, uniqueItems: true },
      },
      required: ['obligationId', 'probeId', 'offsetsMs'],
      additionalProperties: false,
    },
    async execute(_id, parameters, signal, _update, ctx) {
      checkVision(ctx.model)
      if (typeof parameters.obligationId !== 'string' || typeof parameters.probeId !== 'string')
        throw new Error('Frame extraction requires an obligationId and probeId.')
      const probeId = refs.probeId(parameters.obligationId, parameters.probeId)
      const result = await request(new URL('/frames', url).href, { ...parameters, probeId }, signal) as BrowserProbeResponse
      return probeOutput(result, refs, 'frames')
    },
  })
  for (const tool of conclusionTools) {
    pi.registerTool({
      ...tool,
      executionMode: 'sequential',
      async execute(_id, parameters, signal, _update, ctx) {
        checkVision(ctx.model)
        const manual = tool.name === 'browser_conclude_explicit'
        if ('evidenceIds' in parameters || 'observations' in parameters ||
          parameters.caseResults?.some(item => 'evidence' in item))
          throw new Error('Use browser_conclude_explicit with findings. Omit manual citation lists and case evidence.')
        if (manual && (!Array.isArray(parameters.findings) || !parameters.basis))
          throw new Error('Explicit citations require findings and basis.')
        if (!manual && ('findings' in parameters || 'target' in parameters || parameters.basis === 'visual'))
          throw new Error('Use browser_conclude_explicit for findings or visual evidence.')
        const result = await request(
          new URL('/conclude', url).href,
          {
            obligationId: parameters.obligationId,
            conclusion: manual ? refs.conclusion(parameters as unknown as FindingJudgment) : parameters,
          },
          signal
        ) as AcceptanceEvidence
        const details = { accepted: true, obligationId: result.obligationId, outcome: result.outcome }
        return {
          content: [{ type: 'text', text: JSON.stringify(details) }],
          details,
        }
      },
    })
  }
}
