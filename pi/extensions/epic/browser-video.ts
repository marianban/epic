import { ownBrowserContext } from './browser-action.ts'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Browser } from 'playwright-core'
import type {
  BrowserProbe,
  ProbeImage,
  ProbeVideo,
} from './browser-evidence-types.ts'
import type { VerificationOperation } from './verification-types.ts'

const decoderUrl = 'https://epic-video.invalid/'
type VideoMetadata = Pick<ProbeVideo, 'durationMs' | 'width' | 'height'>

export async function readProbeVideo(input: {
  browser: Browser
  file: string
  operation: VerificationOperation
  offsetsMs: number[]
}): Promise<{ metadata: VideoMetadata; frames: string[] }> {
  input.operation.remainingMs()
  const context = await input.browser.newContext()
  let closeContext = () => context.close()
  try {
    // Closing a context during newPage can leave Playwright waiting for
    // a page event that never arrives. Check for disconnects after setup.
    const page = await context.newPage()
    closeContext = ownBrowserContext(context, input.operation.signal)
    input.operation.signal.throwIfAborted()
    await page.route(decoderUrl, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Probe video decoder</title>',
      })
    )
    await page.route(new URL('recording.webm', decoderUrl).href, (route) =>
      route.fulfill({ contentType: 'video/webm', path: input.file })
    )
    await page.goto(decoderUrl, { timeout: input.operation.remainingMs() })
    return await page.evaluate(
      /* ignore coverage: Playwright serializes this function into Chromium. */
      async ({ offsetsMs, timeoutMs }) => {
        const video = document.createElement('video')
        video.muted = true
        document.body.append(video)
        const signal = AbortSignal.timeout(timeoutMs)
        const waitFor = (event: string) =>
          new Promise<void>((resolve, reject) => {
            const listeners = new AbortController()
            const finish = (error?: unknown) => {
              listeners.abort()
              if (error) reject(error)
              else resolve()
            }
            if (signal.aborted) return finish(signal.reason)
            video.addEventListener(event, () => finish(), {
              signal: listeners.signal,
            })
            video.addEventListener(
              'error',
              () =>
                finish(
                  new Error(video.error?.message || 'WebM decode failed.')
                ),
              { signal: listeners.signal }
            )
            signal.addEventListener('abort', () => finish(signal.reason), {
              signal: listeners.signal,
            })
          })
        const response = await fetch('/recording.webm', { signal })
        if (!response.ok)
          throw new Error(`Recording load failed: HTTP ${response.status}.`)
        const source = URL.createObjectURL(await response.blob())
        try {
          const loaded = waitFor('loadeddata')
          video.src = source
          await loaded
          const metadata = {
            durationMs: video.duration * 1000,
            width: video.videoWidth,
            height: video.videoHeight,
          }
          if (
            !Number.isFinite(metadata.durationMs) ||
            metadata.durationMs <= 0 ||
            !metadata.width ||
            !metadata.height
          )
            throw new Error(
              'Recording has no finite duration or video dimensions.'
            )
          const frames: string[] = []
          const canvas = document.createElement('canvas')
          canvas.width = metadata.width
          canvas.height = metadata.height
          const drawing = canvas.getContext('2d')
          if (!drawing)
            throw new Error('Video frame decoder could not open a canvas.')
          for (const offsetMs of offsetsMs) {
            signal.throwIfAborted()
            if (offsetMs >= metadata.durationMs)
              throw new Error(
                `Offset ${offsetMs}ms is outside the ${metadata.durationMs}ms recording.`
              )
            const seconds = offsetMs / 1000
            if (video.currentTime !== seconds) {
              const seeked = waitFor('seeked')
              video.currentTime = seconds
              await seeked
            }
            drawing.drawImage(video, 0, 0)
            frames.push(
              canvas
                .toDataURL('image/png')
                .slice('data:image/png;base64,'.length)
            )
          }
          return { metadata, frames }
        } finally {
          URL.revokeObjectURL(source)
        }
      },
      {
        offsetsMs: input.offsetsMs,
        timeoutMs: Math.ceil(input.operation.remainingMs()),
      }
    )
  } finally {
    await closeContext()
  }
}

export async function extractProbeVideoFrames(input: {
  browser: Browser
  probe: BrowserProbe
  offsetsMs: unknown
  maxFrames: number
  artifactRoot: string
  operation: VerificationOperation
}): Promise<ProbeImage[]> {
  const { probe, offsetsMs } = input
  const video = probe.video
  if (!video) throw new Error('This browser probe has no recording.')
  if (
    !Array.isArray(offsetsMs) ||
    !offsetsMs.length ||
    offsetsMs.length > input.maxFrames ||
    offsetsMs.some(
      (offset) =>
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset >= video.durationMs
    ) ||
    new Set(offsetsMs).size !== offsetsMs.length
  )
    throw new Error(
      `Provide 1–${input.maxFrames} distinct integer offsets in milliseconds, from 0 up to (excluding) ${video.durationMs}.`
    )
  const offsets: number[] = [...offsetsMs]
  offsets.sort((a, b) => a - b)
  const decoded = await readProbeVideo({
    browser: input.browser,
    operation: input.operation,
    file: video.path,
    offsetsMs: offsets,
  })
  const artifact = path.join(
    input.artifactRoot,
    `${randomUUID()}-video-frames.json`
  )
  const images: ProbeImage[] = offsets.map((offsetMs) => {
    const id = randomUUID()
    return {
      id,
      path: path.join(input.artifactRoot, `${id}-frame.png`),
      width: decoded.metadata.width,
      height: decoded.metadata.height,
      timestamp: video.startedAt + offsetMs,
      videoFrame: { offsetMs, artifact },
    }
  })
  try {
    for (const [index, image] of images.entries()) {
      input.operation.remainingMs()
      await fs.writeFile(
        image.path,
        Buffer.from(decoded.frames[index], 'base64'),
        { flag: 'wx' }
      )
    }
    await fs.writeFile(
      artifact,
      JSON.stringify(
        { probeId: probe.id, videoPath: video.path, images },
        null,
        2
      ),
      { flag: 'wx' }
    )
  } catch (error) {
    await Promise.all(images.map((image) => fs.rm(image.path, { force: true })))
    throw error
  }
  return images
}
