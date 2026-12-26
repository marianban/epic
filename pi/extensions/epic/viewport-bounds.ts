import type {
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'
import type { VerificationObligation } from './verification-types.ts'

type Bounds = NonNullable<VerificationObligation['viewportBounds']>

export function assertViewportPass(
  bounds: Bounds,
  probes: BrowserProbe[],
  conclusion: BrowserConclusion
) {
  if (!conclusion.temporalComparison?.trim())
    throw new Error(
      'Explain immediate and settled measurements under the approved overflow rule.'
    )
  for (const viewport of bounds.viewports) {
    let measured = false
    for (const probe of probes) {
      for (const [index, step] of probe.steps.entries()) {
        if (
          step.action !== 'resize' ||
          step.width !== viewport.width ||
          step.height !== viewport.height
        )
          continue
        const end = probe.steps.findIndex(
          (s, i) => i > index && s.action === 'resize'
        )
        const samples = probe.observations.flatMap((o) => {
          if (
            o.stepIndex <= index ||
            (end >= 0 && o.stepIndex >= end) ||
            o.kind !== 'observation' ||
            !o.value ||
            typeof o.value !== 'object' ||
            !('overflowPx' in o.value)
          )
            return []
          if (o.viewport?.width !== viewport.width || o.viewport.height !== viewport.height)
            throw new Error('Overflow measurement does not match the approved viewport.')
          const px = o.value.overflowPx
          if (typeof px !== 'number' || !Number.isFinite(px) || px < 0)
            throw new Error('Expected finite nonnegative overflowPx.')
          if (!conclusion.evidenceIds.includes(o.id))
            throw new Error('Retain earlier overflow measurement ' + o.id)
          return [{ ...o, px }]
        })
        const first = samples[0]
        if (!first) continue
        const settled = samples.filter(
          (s) => s.timestamp - first.timestamp >= bounds.observationMs
        )
        const required =
          bounds.temporaryOverflow === 'forbidden' ? samples : settled
        if (required.some((s) => s.px > bounds.tolerancePx))
          throw new Error(
            'Overflow exceeds the approved tolerance during the required observation period.'
          )
        if (first.stepIndex === index + 1 && settled.length) measured = true
      }
    }
    if (!measured)
      throw new Error(
        `Missing immediate and settled overflowPx for ${viewport.width}×${viewport.height}.`
      )
  }
}
