import { browserActionOperation, ownBrowserContext } from './browser-action.ts'
import { validateMeasurement } from './browser-measurements.ts'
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
  requestSignal: AbortSignal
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
  input.steps.forEach(step => validateMeasurement(step, input.obligation))
  validateCaptureBudget(input.steps, input.limits)
  const execution = input.execution
  const timeout = new AbortController()
  const local = AbortSignal.any([input.requestSignal, timeout.signal])
  const operation = browserActionOperation(execution.operation, local, input.limits.actionTimeoutMs)
  operation.remainingMs()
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
  let closeContext = () => context.close()
  const videoPath = path.join(execution.artifactRoot, `${id}-video.webm`)
  const stepTimings: ProbeVideo['stepTimings'] = []
  let recording: { page: Page; startedAt: number } | undefined
  let tracing = false
  let captureDurationMs = 0
  try {
    operation.remainingMs()
    await context.tracing.start({ screenshots: true, snapshots: true })
    tracing = true
    // Closing a context during newPage can leave Playwright waiting for
    // a page event that never arrives. Check for disconnects after setup.
    const page = await context.newPage()
    closeContext = ownBrowserContext(context, local)
    local.throwIfAborted()
    const videoStartedAt = execution.nowMs()
    await page.screencast.start({ path: videoPath, size: viewport })
    recording = { page, startedAt: videoStartedAt }
    input.monitor(page, probe.runtimeErrors)
    const readyTimer = setTimeout(() => timeout.abort(new Error('Browser readiness timed out.')), operation.remainingMs())
    try {
      await input.ready(page)
    } finally {
      clearTimeout(readyTimer)
    }
    for (const [stepIndex, step] of input.steps.entries()) {
      const budget = operation.remainingMs()
      const timing = {
        stepIndex,
        startOffsetMs: execution.nowMs() - videoStartedAt,
        endOffsetMs: 0,
      }
      stepTimings.push(timing)
      const timer = setTimeout(() => timeout.abort(new Error(
        `Browser step ${stepIndex} (${step.action}) timed out after ${budget}ms.`
      )), budget)
      try {
        if (step.action === 'capture') {
          const start = execution.nowMs()
          await captureFrames({
            page,
            step,
            stepIndex,
            artifactRoot: execution.artifactRoot,
            operation,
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
            operation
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
        clearTimeout(timer)
        timing.endOffsetMs = execution.nowMs() - videoStartedAt
      }
      local.throwIfAborted()
      if (probe.runtimeErrors.length) break
    }
  } catch (error) {
    const cause = local.aborted ? local.reason : error
    probe.probeErrors.push(cause instanceof Error ? cause.message : String(cause))
  } finally {
    // BrowserExecution closes the entire browser on abort. Do not start a
    // competing context or recording shutdown after disconnection.
    const cancelled = operation.signal.aborted
    if (recording && !cancelled) {
      try {
        await recording.page.screencast.stop()
        const { metadata } = await readProbeVideo({
          browser: input.browser,
          file: videoPath,
          operation,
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
        if (execution.operation.signal.aborted) await input.awaitCancellation()
        else await closeContext()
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
