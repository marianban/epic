import type { CaseInspection } from './browser-case-review.ts'
import type { ReviewHistory } from './acceptance-review-scope.ts'
import type {
  BrowserSmokeResult,
  CheckSuiteResult,
  EpicDomainState,
  ReviewResult,
  ProbeReport,
} from './types.ts'
import type { BrowserProbe, RecordedBrowserConclusion } from './browser-evidence-types.ts'

import type { BoundSourceRange } from './source-path.ts'
import type { ApprovedCriterion, VerificationMethod, VerificationExecution, VerificationPlan } from './verification-contract.ts'
export type { VerificationExecution, ApprovedCriterion, BrowserStep, VerificationMethod, VerificationObligation, VerificationPlan } from './verification-contract.ts'
export type EvidenceGap =
  'human_only' | 'blocked' | 'not_attempted' | 'inconclusive'
export type CriterionStatus =
  'met' | 'partially_met' | 'not_met' | 'manual_review_pending'
export type EvidenceOutcome = 'pass' | 'fail' | 'likely-fail' | 'inconclusive'
export interface SuspectedFailure {
  contradiction: string
  uncertainty: string
  confirmationCheck: string
}
export interface AcceptanceEvidence {
  obligationId: string
  criterionId: string
  expected: string
  actual: string
  outcome: EvidenceOutcome
  suspectedFailure?: SuspectedFailure
  gap?: EvidenceGap
  method: VerificationMethod
  artifacts: string[]
  attachments?: string[]
  attempt: number
  /** Verification attempt identifier, independent of candidate file contents. */
  identity: string
  source?: {
    explanation: string
    candidateRevision: number
    references: BoundSourceRange[]
  }
  executionKind?: VerificationExecution['kind']
  reproduction?: string
  correctionExhausted?: boolean
  failure?: 'deliverable' | 'application' | 'verification' | 'infrastructure' | 'interrupted'
  conclusion?: RecordedBrowserConclusion
}
export interface VerificationWorkItem {
  id: string
  kind: 'criterion' | 'check' | 'smoke' | 'semantic'
  criterionId?: string
  escalation?: string
  feedback: string
  action: 'repair' | 'verify'
}
export interface VerificationSchedule {
  phase: 'initial_full' | 'targeted' | 'final_full' | 'done'
  queue: VerificationWorkItem[]
  deferred: VerificationWorkItem[]
  finalRequired: boolean
  processedCycleId?: string
  repairInvocationId?: string
}
export interface VerificationProblem {
  stage: 'fast' | 'full' | 'browser_setup' | 'browser_smoke' | 'browser_exploration' | 'obligation' | 'semantic_review' | 'evidence_review' | 'interruption'
  obligationIds: string[]
  message: string
}
export interface BrowserEvidenceReview {
  caseInspections?: CaseInspection[]
  identity: string
  obligationIds: string[]
  result: ReviewResult
  limitations: string[]
}
export interface CommandCorrection {
  disputed?: true
  obligationId: string
  diagnostic: string
  execution?: VerificationExecution
}
export type VerificationStage = 'fast' | 'full' | 'smoke' | 'checks' | 'observations' | 'validation' | 'evidence_review' | 'semantic_review' | 'aggregation'
export type StageActivity = Partial<Record<VerificationStage, 'fresh' | 'reused' | 'skipped' | 'interrupted'>>
export interface VerificationCycle {
  checkpoint?: {
    inputs: string
    digest: string
    stages: VerificationStage[]
    artifacts: Record<string,string>
  }
  activity?: StageActivity
  interruptions?: { activity: StageActivity; diagnostics: string[] }[]
  kind: 'initial_full' | 'targeted' | 'final_full'
  additionalTargets?: VerificationWorkItem[]
  target?: VerificationWorkItem
  repairInvocationId?: string
  completed: boolean
  candidateRevision: number
  humanPasses?: HumanDecision[]
  id: string
  /** Verification attempt identifier, independent of candidate file contents. */
  identity: string
  attempt: number
  fast?: CheckSuiteResult
  full?: CheckSuiteResult
  smoke?: BrowserSmokeResult
  review?: ReviewResult
  commandCorrections?: CommandCorrection[]
  evidenceReviews: BrowserEvidenceReview[]
  browserOpened?: true
  evidence: AcceptanceEvidence[]
  problems: VerificationProblem[]
  artifacts: string[]
  state: EpicDomainState
  plan?: VerificationPlan
  invalidated?: string
  probes?: BrowserProbe[]
}
export interface AllowanceGrant {
  repairs: number
  timeMs: number
  reason: string
  at: number
  afterInvocationId?: string
}
export interface ImplementationNote {
  suspectedFaultyProbe?: ProbeReport
  summary: string
  checks: string[]
}
export interface AllowanceInvocation {
  implementation?: ImplementationNote
  id: string
  kind: 'repair' | 'infrastructure'
  reason: string
  at: number
  completed: boolean
  additionalRepairIds?: string[]
  repairItemId?: string
}
export type FailureDisposition = 'request_fix' | 'false_positive' | 'accepted_noncritical'
export interface HumanDecision {
  /** Legacy accept_unresolved/confirm/defer decisions remain audit data only. */
  kind: 'approve' | 'accept_unresolved' | 'confirm' | 'defer' | FailureDisposition
  /** Verification attempt identifier, independent of candidate file contents. */
  identity: string
  reportId: string
  obligations: string[]
  reason: string
  at: number
}
export type ManualReviewStatus = 'not_checked' | 'passed' | 'failed'
export interface ManualReviewItem {
  id: string
  text: string
  status: ManualReviewStatus
  observation: string
  updatedAt: number
}
export interface ManualReview {
  failureReviewCompletedAt?: number
  taskId: string
  identity: string
  reportId: string
  items: ManualReviewItem[]
  createdAt: number
}
export interface HumanRepairRequest {
  identity: string
  reportId: string
  feedback: string
  at: number
  invocationId?: string
  completed: boolean
}
export interface TaskVerificationRecord {
  initialImplementation?: ImplementationNote
  formatVersion: typeof import('./ledger-version.ts').ledgerVersion
  findings: RegisteredFinding[]
  findingReviews: FindingReviewRecord[]
  schedule: VerificationSchedule
  manualReviews: ManualReview[]
  humanRepairRequests: HumanRepairRequest[]
  taskId: string
  criteria: ApprovedCriterion[]
  criterionVersion: number
  plan?: VerificationPlan
  pendingReview?: ReviewHistory
  pendingCorrection?: import('./acceptance-correction.ts').PendingCorrection
  plans: { plan: VerificationPlan; artifact: string }[]
  repairsPerItemLimit: number
  infrastructureLimit: number
  timeAllowanceMs: number
  startedAt?: number
  deadline?: number
  pausedAt?: number
  invocations: AllowanceInvocation[]
  grants: AllowanceGrant[]
  cycles: VerificationCycle[]
  report?: HumanReviewReport
  decisions: HumanDecision[]
  state?: EpicDomainState
}
export interface HumanReviewReport {
  id: string
  taskId: string
  /** Verification attempt identifier, independent of candidate file contents. */
  identity: string
  criterionVersion: number
  scenarioVersion?: number
  disagreements?: string[]
  readiness: 'verified' | 'issues_remaining' | 'needs_manual_confirmation'
  findings: RegisteredFinding[]
  criteria: {
    id: string
    text: string
    status: CriterionStatus
    revalidation?: { revision: number; status: CriterionStatus }
    evidence: AcceptanceEvidence[]
  }[]
  unresolved: string[]
  problems: string[]
  cycle?: VerificationCycle
  history: VerificationCycle[]
  usage: {
    repairs: number
    infrastructure: number
    repairsPerItemLimit: number
    repairItems: { id: string; used: number; limit: number }[]
    infrastructureLimit: number
    remainingMs: number
    consumedMs: number
  }
  grants: AllowanceGrant[]
  artifacts: string[]
  invocations: AllowanceInvocation[]
}
export interface VerificationOperation {
  signal: AbortSignal
  remainingMs(): number
  taskHistory?: string
  repair?: { record: TaskVerificationRecord; invocationId: string }
  bridge?: { url: string; token: string; invocationId: string }
}
export type TaskDecisionRequest =
  | { kind: 'approve' }
  | {
      kind: 'verify'
      identity: string
      reportId: string
      timeMs: number
      reason: string
    }
  | {
      kind: 'complete_failure_review'
      identity: string
      reportId: string
      reason: string
    }
  | {
      kind: 'review_failure'
      identity: string
      reportId: string
      failureId: string
      disposition: FailureDisposition | 'not_checked'
      reason: string
    }
  | {
      kind: 'update_manual_review'
      identity: string
      reportId: string
      itemId: string
      status: ManualReviewStatus
      observation: string
      reason: string
    }
  | {
      kind: 'grant'
      identity: string
      reportId: string
      repairs: number
      timeMs: number
      reason: string
    }
  | {
      kind: 'revise_criteria'
      identity: string
      reportId: string
      criteria: string[]
      reason: string
    }

export interface RegisteredFinding {
  id: string
  feedback: ReviewResult['findings'][number]
  status: 'open' | 'resolved' | 'superseded'
  canonicalId?: string
  originatingReviewId: string
  latestReviewId: string
}
export interface FindingReviewContext {
  findings: RegisteredFinding[]
  resolved?: RegisteredFinding[]
  repairCandidates?: string[]
  additionalTargets?: string[]
  targetId?: string
}
export interface FindingReviewRecord {
  id: string
  cycleId: string
  kind: 'semantic' | 'evidence'
  context: FindingReviewContext
  result: ReviewResult
}
