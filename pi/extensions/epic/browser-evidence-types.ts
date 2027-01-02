import type { BrowserStep, EvidenceGap, EvidenceOutcome, SuspectedFailure } from './verification-types.ts'

export interface BrowserProbeLimits {
  actionTimeoutMs: number
  maxFrames: number
  maxCaptureDurationMs: number
}

export interface ProbeObservation {
  id: string
  stepIndex: number
  timestamp: number
  viewport?: { width: number; height: number }
  kind: 'observation' | 'assertion' | 'fixture'
  value: unknown
  passed?: boolean
}

export interface ProbeImage {
  id: string
  stepIndex?: number
  timestamp: number
  width: number
  height: number
  selector?: string
  path: string
  videoFrame?: { offsetMs: number; artifact: string }
}

export interface ProbeVideo {
  path: string
  startedAt: number
  durationMs: number
  width: number
  height: number
  stepTimings: { stepIndex: number; startOffsetMs: number; endOffsetMs: number }[]
}

export interface BrowserProbe {
  id: string
  obligationId: string
  criterionId: string
  identity: string
  attempt: number
  invocationId: string
  startedAt: number
  completedAt: number
  steps: BrowserStep[]
  observations: ProbeObservation[]
  images: ProbeImage[]
  runtimeErrors: string[]
  probeErrors: string[]
  artifact: string
  trace: string
  video?: ProbeVideo
}

export function browserProbeArtifacts(probe: BrowserProbe): string[] {
  return [...new Set([
    probe.artifact,
    ...probe.images.flatMap(image => [image.path, ...(image.videoFrame ? [image.videoFrame.artifact] : [])]),
    ...(probe.trace ? [probe.trace] : []),
    ...(probe.video ? [probe.video.path] : []),
  ])]
}

export interface ConclusionObservation {
  /** Stable subject name shared by observations of the same target. */
  target: string
  /** Distinguishing appearance/location, selector, or state path. */
  targetIdentity: string
  evidenceId: string
  property: string
  /** Observed value, including units/coordinate frame where applicable. */
  value: string
}

export interface ConclusionSelfCheck {
  alternativeExplanation: string
  counterEvidence: string
  wouldPassIfBroken: boolean
  reasoning: string
}

export interface BrowserCaseResult {
  caseId: string
  outcome: EvidenceOutcome
  gap?: string
  suspectedFailure?: SuspectedFailure
  evidence: {
    key: string
    probeId: string
    evidenceId: string
    property: string
    targetIdentity?: string
  }[]
}

export interface BrowserConclusion {
  caseResults?: BrowserCaseResult[]
  obligationId: string
  outcome: EvidenceOutcome
  suspectedFailure?: SuspectedFailure
  gap?: EvidenceGap
  evidenceIds: string[]
  explanation: string
  observations: ConclusionObservation[]
  selfCheck: ConclusionSelfCheck
  limitations: string[]
  basis: 'observations' | 'visual' | 'motion'
  /** Required when citing more than one fresh-page probe. */
  separateExecutions?: string
  /** Required for motion; cite at least two timed observations in one probe. */
  temporalComparison?: string
}

export interface RecordedBrowserConclusion extends BrowserConclusion {
  id: string
  invocationId: string
  timestamp: number
}

export interface BrowserProbeResponse {
  requiredKeys?: string[]
  coverage?: {
    complete: boolean
    cases: { caseId?: string; missing: string[]; ambiguous: string[] }[]
    problems: string[]
  }
  probe: BrowserProbe
  images: { id: string; mimeType: 'image/png'; data: string }[]
}
