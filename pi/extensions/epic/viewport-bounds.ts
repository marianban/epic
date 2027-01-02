import type { BrowserValidation } from './browser-validation.ts'
import type {
  BrowserConclusion,
  BrowserProbe,
} from './browser-evidence-types.ts'
import type { VerificationObligation } from './verification-types.ts'

type Bounds = NonNullable<VerificationObligation['viewportBounds']>

export function validateViewportPass(
  bounds: Bounds,
  probes: BrowserProbe[],
  conclusion: BrowserConclusion,
  issues: BrowserValidation
) {
  if (typeof conclusion.temporalComparison !== 'string' || !conclusion.temporalComparison.trim())
    issues.add(
      'MISSING_COMPARISON',
      'temporalComparison',
      'Explain immediate and settled measurements under the approved overflow rule.'
    )
  for (const [i, viewport] of bounds.viewports.entries()) {
    const path = `viewportBounds.viewports[${i}]`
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
          if (
            o.viewport?.width !== viewport.width ||
            o.viewport.height !== viewport.height
          )
            issues.add(
              'VIEWPORT_MISMATCH',
              path + '.' + o.id,
              'Overflow measurement does not match the approved viewport.'
            )
          const px = o.value.overflowPx
          if (typeof px !== 'number' || !Number.isFinite(px) || px < 0) {
            issues.add(
              'INVALID_OVERFLOW',
              path + '.' + o.id,
              'Expected finite nonnegative overflowPx.'
            )
            return []
          }
          if (!conclusion.evidenceIds.includes(o.id))
            issues.add(
              'UNCITED_OVERFLOW',
              path + '.' + o.id,
              'Retain earlier overflow measurement ' + o.id
            )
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
          issues.add(
            'OVERFLOW_EXCEEDED',
            path,
            'Overflow exceeds the approved tolerance during the required observation period.'
          )
        if (first.stepIndex === index + 1 && settled.length) measured = true
      }
    }
    if (!measured)
      issues.add(
        'MISSING_OVERFLOW_SAMPLES',
        path,
        `Missing immediate and settled overflowPx for ${viewport.width}×${viewport.height}.`
      )
  }
}
