import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Browser, Page } from 'playwright-core'
import type { BrowserExecutionInput } from './browser-execution.ts'
import type {
  BrowserStep,
  VerificationObligation,
} from './verification-types.ts'
import type {
  BrowserProbe,
  BrowserProbeLimits,
  ProbeVideo,
} from './browser-evidence-types.ts'
import { validateBrowserStep } from './verification-plan.ts'
import { captureFrames, validateCaptureBudget } from './browser-capture.ts'
import { executeBrowserStep } from './browser-steps.ts'
import { readProbeVideo } from './browser-video.ts'

export async function runBrowserProbe(input: {
  browser: Browser
  execution: BrowserExecutionInput
  obligation: VerificationObligation
  steps: BrowserStep[]
  invocationId: string
  limits: BrowserProbeLimits
  awaitCancellation(): Promise<void>
  ready(page: Page): Promise<void>
  monitor(page: Page, errors: string[]): void
}): Promise<BrowserProbe> {
  if (
    !Array.isArray(input.steps) ||
    !input.steps.length ||
    input.steps.length > 100
  )
    throw new Error('A browser probe requires 1–100 steps.')
  input.steps.forEach((step, i) => validateBrowserStep(step, `steps[${i}]`))
  validateCaptureBudget(input.steps, input.limits)
  const execution = input.execution
  execution.operation.remainingMs()
  const id = randomUUID()
  const probe: BrowserProbe = {
    id,
    obligationId: input.obligation.id,
    criterionId: input.obligation.criterionId,
    identity: execution.identity,
    attempt: execution.attempt,
    invocationId: input.invocationId,
    startedAt: execution.nowMs(),
    completedAt: execution.nowMs(),
    steps: input.steps,
    observations: [],
    images: [],
    runtimeErrors: [],
    probeErrors: [],
    artifact: path.join(execution.artifactRoot, `${id}-probe.json`),
    trace: path.join(execution.artifactRoot, `${id}-trace.zip`),
  }
  const viewport = { width: 1280, height: 720 }
  const context = await input.browser.newContext({ viewport })
  const videoPath = path.join(execution.artifactRoot, `${id}-video.webm`)
  const stepTimings: ProbeVideo['stepTimings'] = []
  let recording: { page: Page; startedAt: number } | undefined
  let tracing = false
  let captureDurationMs = 0
  try {
    execution.operation.remainingMs()
    await context.tracing.start({ screenshots: true, snapshots: true })
    tracing = true
    const page = await context.newPage()
    const videoStartedAt = execution.nowMs()
    await page.screencast.start({ path: videoPath, size: viewport })
    recording = { page, startedAt: videoStartedAt }
    input.monitor(page, probe.runtimeErrors)
    await input.ready(page)
    for (const [stepIndex, step] of input.steps.entries()) {
      execution.operation.remainingMs()
      const timing = {
        stepIndex,
        startOffsetMs: execution.nowMs() - videoStartedAt,
        endOffsetMs: 0,
      }
      stepTimings.push(timing)
      try {
        if (step.action === 'capture') {
          const start = execution.nowMs()
          await captureFrames({
            page,
            step,
            stepIndex,
            artifactRoot: execution.artifactRoot,
            operation: execution.operation,
            nowMs: execution.nowMs,
            images: probe.images,
            maxDurationMs:
              input.limits.maxCaptureDurationMs - captureDurationMs,
          })
          captureDurationMs += execution.nowMs() - start
        } else {
          const observation = await executeBrowserStep(
            page,
            step,
            execution.operation
          )
          if (observation)
            probe.observations.push({
              ...observation,
              ...((input.obligation.viewportBounds || input.obligation.specification) && {
                viewport: await page.evaluate<{ width: number; height: number }>(
                  '({ width: innerWidth, height: innerHeight })'
                ),
              }),
              id: randomUUID(),
              stepIndex,
              timestamp: execution.nowMs(),
            })
        }
      } finally {
        timing.endOffsetMs = execution.nowMs() - videoStartedAt
      }
      if (probe.runtimeErrors.length) break
    }
  } catch (error) {
    probe.probeErrors.push(
      error instanceof Error ? error.message : String(error)
    )
  } finally {
    // BrowserExecution closes the entire browser on abort. Do not start a
    // competing context or recording shutdown after disconnection.
    const cancelled = execution.operation.signal.aborted
    if (recording && !cancelled) {
      try {
        await recording.page.screencast.stop()
        const { metadata } = await readProbeVideo({
          browser: input.browser,
          file: videoPath,
          operation: execution.operation,
          offsetsMs: [],
        })
        probe.video = {
          path: videoPath,
          startedAt: recording.startedAt,
          ...metadata,
          stepTimings,
        }
      } catch (error) {
        probe.probeErrors.push(`Video recording: ${String(error)}`)
      }
    }
    try {
      if (tracing && !cancelled) await context.tracing.stop({ path: probe.trace })
      else probe.trace = ''
    } catch (error) {
      probe.probeErrors.push(`Trace cleanup: ${String(error)}`)
      probe.trace = ''
    } finally {
      try {
        if (cancelled) await input.awaitCancellation()
        else await context.close()
      } catch (error) {
        probe.probeErrors.push(`Context cleanup: ${String(error)}`)
      }
    }
    probe.completedAt = execution.nowMs()
    await fs.writeFile(probe.artifact, JSON.stringify(probe, null, 2), {
      flag: 'wx',
    })
  }
  return probe
}
