import type { BrowserProbeResponse } from './browser-evidence-types.ts'
import type { BrowserReferences } from './browser-references.ts'

export function probeOutput(
  result: BrowserProbeResponse,
  refs: BrowserReferences,
  kind: 'probe' | 'frames'
) {
  const { probe, images, coverage } = result
  if (kind === 'probe' && !coverage)
    throw new Error('Missing measurement coverage in browser probe response.')
  const probeId = refs.register(probe)
  const { video } = probe
  const start = video ? video.startedAt : probe.startedAt
  const frames = new Map(probe.images.map((image) => [image.id, image]))
  const details = {
    probeId,
    obligationId: probe.obligationId,
    ...(kind === 'probe' && {
      observations: probe.observations.map((o) => ({
        id: refs.alias(o.id),
        stepIndex: o.stepIndex,
        offsetMs: o.timestamp - start,
        kind: o.kind,
        value: o.value,
        viewport: o.viewport,
        passed: o.passed,
      })),
      runtimeErrors: probe.runtimeErrors,
      probeErrors: probe.probeErrors,
      coverage,
      requiredKeys: result.requiredKeys,
      video: video && {
        durationMs: video.durationMs,
        width: video.width,
        height: video.height,
        stepTimings: video.stepTimings,
      },
    }),
    images: images.map(({ id }) => {
      const frame = frames.get(id)
      if (!frame) throw new Error('Missing browser frame metadata.')
      return {
        id: refs.alias(id),
        stepIndex: frame.stepIndex,
        offsetMs: frame.timestamp - start,
        width: frame.width,
        height: frame.height,
        selector: frame.selector,
      }
    }),
  }
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(details) },
      ...images.flatMap((frame) => [
        {
          type: 'text' as const,
          text: `Image evidence ID: ${refs.alias(frame.id)}`,
        },
        { type: 'image' as const, mimeType: frame.mimeType, data: frame.data },
      ]),
    ],
    details,
  }
}
