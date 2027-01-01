import { refreshEpicReport } from './epic-report.ts'
import { interruptedReview, resumeReviewMessage } from './final-verification-status.ts'
import { inspectedCase } from './browser-case-review.ts'
import { caseReportLines } from './browser-case-report.ts'
import { reviewDisagreements } from './verification-outcomes.ts'
import { progressCriteria } from './verification-progress.ts'
import { reportVerificationCycle } from './verification-report-cycle.ts'
import { repairItemUsage } from './repair-allowance.ts'
import { createManualReview } from './manual-review.ts'
import { canRepairTask } from './task-review-policy.ts'
import { hasLikelyFailure } from './evidence-outcome.ts'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { EpicDomainState } from './types.ts'
import type {
  TaskVerificationRecord,
  HumanReviewReport,
} from './verification-types.ts'
import { persistImmutableJsonArtifact, appendEvent } from './persistence.ts'
import type { VerificationStore } from './verification-store.ts'

export function constructReviewReport(
  record: TaskVerificationRecord,
  identity: string,
  remainingMs: number
): HumanReviewReport {
  const cycle = reportVerificationCycle(record, identity)
  const criteria = progressCriteria(record, identity, cycle)
  const disagreements = reviewDisagreements(cycle, criteria)
  const unresolved = criteria.flatMap((c) =>
    c.evidence.filter((e) => e.outcome !== 'pass').map((e) => e.obligationId)
  )
  for (const criterion of criteria) {
    if (!criterion.evidence.length) unresolved.push(criterion.id)
    if (criterion.status === 'met' && cycle?.review?.acceptanceCriteria.some(a =>
      (a.criterion === criterion.id || a.criterion === criterion.text) && a.status !== 'met'))
      unresolved.push('review:conflict:' + criterion.id)
  }
  const task = cycle?.state.tasks?.[cycle.state.currentTaskIndex]
  const checks = [
    ...(cycle?.fast?.checks ?? []),
    ...(cycle?.full?.checks ?? []),
  ]
  const reviewFindings = record.findings.filter(f => f.status === 'open' && f.feedback.severity !== 'suggestion')
  const mandatoryMissing =
    !cycle?.fast ||
    !cycle.full ||
    !cycle.review ||
    (task?.requiredChecks.includes('browser-smoke') && !cycle.smoke?.passed)
  for (const name of task?.requiredChecks ?? []) {
    if (
      name === 'browser-smoke'
        ? !cycle?.smoke?.passed
        : !checks.some((c) => c.name === name && c.passed && !c.skipped)
    )
      unresolved.push(`check:${name}`)
  }
  if (!cycle?.fast) unresolved.push('check:fast')
  if (!cycle?.full) unresolved.push('check:full')
  if (!cycle?.review) unresolved.push('review:semantic')
  if (cycle && !cycle.completed) unresolved.push('verification:incomplete')
  if (cycle?.smoke && !cycle.smoke.passed)
    unresolved.push('check:browser-smoke')
  for (const entry of cycle?.evidence ?? []) {
    if (entry.method !== 'agent_browser' || !entry.conclusion) continue
    if (entry.conclusion.caseResults && cycle) {
      for (const item of entry.conclusion.caseResults) {
        if (inspectedCase(cycle, entry, item.caseId)?.status !== 'supported')
          unresolved.push(`review:evidence:${entry.obligationId}:${item.caseId}`)
      }
      continue
    }
    const fullReview = record.cycles.some(c => !c.invalidated && c.kind !== 'targeted' && c.identity === entry.identity && c.review)
    const focusedReview = cycle?.evidenceReviews.some(r =>
      r.identity === entry.identity && r.obligationIds.includes(entry.obligationId) && !r.limitations.length)
    if (!fullReview && !focusedReview) unresolved.push(`review:evidence:${entry.obligationId}`)
  }
  const pendingItems = [...record.schedule.queue, ...record.schedule.deferred.filter(item => item.action === 'repair')]
  const pendingRepair = pendingItems.some(item => item.action === 'repair')
  const fullPending = record.schedule.finalRequired
  if (fullPending) unresolved.push('verification:final_full')
  const productFailure =
    pendingRepair ||
    criteria.some((c) => c.status === 'not_met') ||
    checks.some(
      (c) => c.required && !c.passed && ![124, 127].includes(c.exitCode)
    ) ||
    !!cycle?.smoke?.findings.some((f) => f.category !== 'infrastructure') ||
    reviewFindings.length > 0
  unresolved.push(...reviewFindings.map(f => `review:${f.id}`))
  const problems = [...(cycle?.problems.map(p => p.message) ?? [
    'No current verification cycle.',
    ...(record.cycles.at(-1)?.problems.map(p => p.message) ?? []),
  ]), ...pendingItems.filter(item => item.kind !== 'semantic' || item.escalation).map(item => `Pending ${item.action}: ${item.id}. ${item.escalation ?? item.feedback}`), ...(fullPending ? ['Final full verification remains incomplete.'] : [])]
  for (const [i] of problems.entries()) unresolved.push(`problem:${i + 1}`)
  if (cycle?.fast && !cycle.fast.passed) unresolved.push('check:fast')
  if (cycle?.full && !cycle.full.passed) unresolved.push('check:full')
  const readiness = productFailure
    ? 'issues_remaining'
    : unresolved.length ||
        mandatoryMissing ||
        problems.length ||
        criteria.some((c) => c.status !== 'met')
      ? 'needs_manual_confirmation'
      : 'verified'
  return {
    id: randomUUID(),
    taskId: record.taskId,
    identity,
    criterionVersion: record.criterionVersion,
    scenarioVersion: record.plan?.version,
    readiness,
    disagreements,
    findings: structuredClone(record.findings),
    criteria,
    unresolved: [...new Set(unresolved)],
    problems,
    cycle,
    history: record.cycles,
    usage: {
      repairs: record.invocations.filter((i) => i.kind === 'repair').length,
      infrastructure: record.invocations.filter(
        (i) => i.kind === 'infrastructure'
      ).length,
      repairsPerItemLimit: record.repairsPerItemLimit,
      repairItems: repairItemUsage(record),
      infrastructureLimit: record.infrastructureLimit,
      remainingMs,
      consumedMs: Math.max(0, record.timeAllowanceMs - remainingMs),
    },
    grants: record.grants,
    artifacts: cycle?.artifacts ?? [],
    invocations: record.invocations,
  }
}

export function reviewReportMarkdown(report: HumanReviewReport, reportPath: string): string {
  if (!path.isAbsolute(reportPath))
    throw new Error('Review report Markdown requires an absolute output path.')
  const artifactLink = (label: string, target: string): string => {
    const relative = path.relative(path.dirname(reportPath), target)
    const href = relative.split(path.sep).map(segment =>
      encodeURIComponent(segment).replace(/[!'()*]/g, char =>
        `%${char.charCodeAt(0).toString(16).toUpperCase()}`
      )
    ).join('/')
    return `[${label}](${href})`
  }
  const interruption = interruptedReview(report)
  const citedIds = new Set(report.criteria.flatMap(c => c.evidence.flatMap(e => e.conclusion?.evidenceIds ?? [])))
  const seconds = (ms: number) => `${(ms / 1000).toFixed(3)}s`
  return [
    `# Task ${report.taskId} human review`,
    '',
    `Readiness: **${report.readiness}**`,
    ...(interruption
      ? ['', '**Verification interrupted**', interruption, resumeReviewMessage]
      : report.unresolved.includes('verification:final_full')
      ? ['', 'Final verification is pending and blocks approval regardless of finding decisions. Continue requests any remaining fixes, or grants fifteen additional minutes to continue verification and repairs within the existing attempt limits.']
      : []),
    `Verification attempt: ${report.identity}`,
    `Cycle: ${report.cycle?.kind ?? 'not completed'}${report.cycle?.target ? `; target ${report.cycle.target.id}` : ''}`,
    `Report: ${report.id}`,
    '',
    ...report.history.flatMap(c => {
      const runs = [...(c.interruptions ?? []), { activity: c.activity, diagnostics: [] }]
      return runs.filter(run => run.activity).map(run => {
        const stages = Object.entries(run.activity ?? {}).map(([stage, status]) => stage + ' ' + status)
        return ['- Cycle ' + c.attempt + ' — ' + stages.join(', '), ...run.diagnostics].join(' ')
      })
    }),
    ...(report.disagreements ?? []).map(message => '- Evidence conflict — ' + message),
    '',
    '## Acceptance criteria',
    '',
    ...report.criteria.flatMap((c) => [
      `- **${c.id}: ${c.status}** — ${c.text}`,
      ...(c.revalidation ? [`  - Revalidation required. This criterion was ${c.revalidation.status.replaceAll('_', ' ')} on revision ${c.revalidation.revision}.`] : []),
      ...c.evidence.flatMap((e) => {
        const links = e.artifacts.map(p => artifactLink('evidence', p))
        for (const attachment of new Set(e.attachments)) {
          if (path.extname(attachment) === '.webm')
            links.push(artifactLink('Watch recording (WebM)', attachment))
        }
        const origin = e.identity !== report.identity ? ` (from cycle ${e.attempt})` : ''
        const check = e.executionKind ? ' (' + e.executionKind + ')' : ''
        return [
          `  - ${e.obligationId}: ${e.outcome}${origin}${check}${e.failure ? ' (' + e.failure + ')' : ''}${e.gap ? ` (${e.gap})` : ''}. Expected: ${e.expected}. Observed: ${e.actual}${e.reproduction ? ` Reproduce: ${e.reproduction}` : ''}. ${links.join(' ')}`,
          ...caseReportLines(report.cycle, e),
        ]
      }),
      ...c.evidence.flatMap((e) => e.suspectedFailure ? [
        `  - Suspected failure: ${e.suspectedFailure.contradiction}`,
        `  - Uncertainty: ${e.suspectedFailure.uncertainty}`,
        `  - Confirmation check: ${e.suspectedFailure.confirmationCheck}`,
      ] : []),
      ...c.evidence.flatMap(e => e.conclusion ? [
        `  - Conclusion ${e.conclusion.id} (${e.conclusion.basis}): ${e.conclusion.explanation}`,
        `  - Cited evidence: ${e.conclusion.evidenceIds.join(', ') || 'none'}. Limitations: ${e.conclusion.limitations.join('; ') || 'none'}.`,
        ...e.conclusion.observations.map(o => `  - Observation ${o.evidenceId}: ${o.target} (${o.targetIdentity}), ${o.property}: ${o.value}.`),
        `  - Self-check: alternative explanation: ${e.conclusion.selfCheck.alternativeExplanation}; counter-evidence: ${e.conclusion.selfCheck.counterEvidence}; would pass if broken: ${e.conclusion.selfCheck.wouldPassIfBroken}; ${e.conclusion.selfCheck.reasoning}`,
        ...(e.conclusion.temporalComparison ? [`  - Temporal comparison: ${e.conclusion.temporalComparison}`] : []),
        ...(e.conclusion.separateExecutions ? [`  - Separate executions: ${e.conclusion.separateExecutions}`] : []),
      ] : []),
    ]),
    '',
    '## Browser probes (each ran on a fresh page)',
    ...(report.cycle?.probes ?? []).flatMap(p => [
      `- ${artifactLink(`Probe ${p.id}`, p.artifact)}, obligation ${p.obligationId}, invocation ${p.invocationId}, ${p.startedAt}–${p.completedAt}.`,
      ...(p.video ? [`  - ${artifactLink('Watch recording (WebM)', p.video.path)} · ${seconds(p.video.durationMs)} · ${p.video.width}×${p.video.height}.`] : []),
      ...p.observations.map(o => `  - ${o.id} at ${o.timestamp}: ${o.kind}, ${JSON.stringify(o.value)}${o.passed === undefined ? '' : ` (assertion ${o.passed ? 'passed' : 'failed'})`}`),
      ...p.images.map(i => `  - ${artifactLink(`Image ${i.id}`, i.path)} at ${i.videoFrame ? `${seconds(i.videoFrame.offsetMs)} in the recording${citedIds.has(i.id) ? ' (cited)' : ''}` : i.timestamp}, ${i.width}×${i.height}${i.selector ? `, crop ${i.selector}` : ''}.`),
      ...p.runtimeErrors.map(e => `  - Application/runtime error: ${e}`),
      ...p.probeErrors.map(e => `  - Probe error: ${e}`),
    ]),
    '',
    '## Checks and remaining issues',
    '',
    ...[report.cycle?.fast, report.cycle?.full].map((c) =>
      c
        ? `${c.suite}: ${c.passed ? 'passed' : 'failed'}\n${c.checks.map((k) => `- ${k.name}: ${k.skipped ? `skipped (${k.skipReason})` : k.passed ? 'passed' : 'failed'}\n${k.stderrPreview}`).join('\n')}`
        : 'Checks not attempted.'
    ),
    `Browser smoke: ${report.cycle?.smoke ? (report.cycle.smoke.passed ? 'passed' : `failed: ${report.cycle.smoke.findings.map((f) => f.message).join('; ')}`) : 'not attempted or blocked'}`,
    `Semantic review: ${report.cycle?.review ? report.cycle.review.summary : 'not attempted or blocked'}`,
    ...(report.cycle?.evidenceReviews.flatMap(r => [
      `Browser evidence review (${r.identity}; ${r.obligationIds.join(', ')}): ${r.result.summary}`,
      ...r.limitations.map(message => `- Evidence review limitation: ${message}`),
    ]) ?? []),
    ...report.findings.filter(f => f.status === 'open').map(({ id, feedback: f }) =>
      `- review:${id}: ${f.severity}: ${f.message}; ${f.file ?? f.affectedPaths.join(', ')}; reproduce: ${f.failureScenario}; fix: ${f.requiredFix}`),
    ...report.findings.filter(f => f.status !== 'open').map(f =>
      `- Historical finding ${f.id}: ${f.status}${f.canonicalId ? `; canonical ${f.canonicalId}` : ''}; latest review ${f.latestReviewId}.`),
    ...report.problems.map((p) => `- ${p}`),
    '',
    '## Allowances',
    '',
    `Repairs: ${report.usage.repairs} total; limit ${report.usage.repairsPerItemLimit} per item. Infrastructure retries: ${report.usage.infrastructure}/${report.usage.infrastructureLimit}. Time consumed: ${report.usage.consumedMs}ms; remaining: ${report.usage.remainingMs}ms.`,
    ...report.usage.repairItems.map(item => `- ${item.id}: ${item.used}/${item.limit} repair attempts${item.used >= item.limit ? ' (exhausted)' : ''}.`),
    ...report.grants.map(
      (g) => `- Grant: ${g.repairs} repairs, ${g.timeMs}ms: ${g.reason}`
    ),
    ...report.invocations.map(
      (i) =>
        `- ${i.kind} ${i.id}: ${i.completed ? 'completed' : 'interrupted or failed'}; ${i.reason}`
    ),
    '',
    ...report.history.flatMap((c) =>
      (c.commandCorrections ?? []).map(
        (entry) =>
          `- Check correction for ${entry.obligationId} in cycle ${c.attempt} — ${entry.execution ? entry.execution.kind + ' replacement saved' : 'allowance spent without a reliable replacement'}. ${entry.diagnostic}`
      )
    ),
    '## Attempts and artifacts',
    '',
    ...report.history.map(
      (c) =>
        `- Cycle ${c.attempt}: ${c.kind}; ${c.target ? `target ${[c.target, ...(c.additionalTargets ?? [])].map(item => item.id).join(', ')}; ` : ''}${c.identity}; criteria version ${c.plan?.criterionVersion ?? 'unknown'}, scenario version ${c.plan?.version ?? 'unknown'}; ${c.invalidated ?? ''}; ${c.problems.map(p => p.message).join('; ')}; ${c.artifacts.map((p) => artifactLink('artifact', p)).join(' ')}`
    ),
    '',
    ...report.history.flatMap(previous => previous.evidence.flatMap(entry => {
      if (!entry.conclusion?.caseResults || report.criteria.some(criterion =>
        criterion.evidence.some(current => current.conclusion?.id === entry.conclusion?.id))) return []
      return [`- Cycle ${previous.attempt}, ${entry.obligationId}`, ...caseReportLines(previous, entry)]
    })),
    '',
    '## Human decisions',
    '',
    ...(interruption ? ['Choose **Resume verification (+15 minutes)** before reviewing findings.'] : [
      'When Failure Review Steps appear, review them first. Space cycles Unchecked → Pass → Fail → Unchecked. Pass accepts the finding without a fix. Fail requests a fix. Unchecked clears the decision for that finding and leaves it eligible for repair. Enter edits an optional observation.',
      'If final verification is pending, Continue resumes it and skips acceptance steps you passed on the same revision and plan. Once verification finishes and all findings pass, choose Continue to manual review. With no findings, start directly with Manual Review Steps. Every task requires all manual steps to pass before you can choose Continue (approve task). The report retains the original findings and evidence. The verification ledger and dashboard review history record your decisions separately.',
      ...(hasLikelyFailure(report)
        ? ['Observed contradictions, including likely failures, require repair and block approval. Use the recorded evidence to diagnose and fix the behavior; uncertainty about the cause does not require human confirmation before repair.']
        : []),
      ...(canRepairTask(report.readiness, false)
        ? ['Choose Continue (request fixes) in the dashboard to grant one additional attempt per repair item and fifteen additional minutes for the recorded failures.']
        : report.readiness === 'needs_manual_confirmation' && !hasLikelyFailure(report)
          ? ['Verification has unresolved evidence, with no actionable failure recorded. Review it manually.']
          : []),
      'If a manual check reveals incorrect behavior, mark it failed in the dashboard and record an observation to request fixes.',
    ]),
    '',
  ].join('\n')
}

export async function finalizeReviewReport(
  state: EpicDomainState,
  record: TaskVerificationRecord,
  identity: string,
  store: VerificationStore
): Promise<EpicDomainState> {
  record.state = state
  await store.pause(record)
  const report = constructReviewReport(
    record,
    identity,
    store.remaining(record)
  )
  record.report = report
  record.manualReviews.push(createManualReview(state, report, store.clock.nowMs()))
  await store.write(record)
  const relative = path.join(
    'reviews',
    `task-${state.currentTaskIndex + 1}-${report.id}-acceptance.json`
  )
  const file = await persistImmutableJsonArtifact(state, relative, report)
  const markdownPath = file.replace(/\.json$/, '.md')
  const summary = await refreshEpicReport(state)
  await fs.writeFile(
    markdownPath,
    reviewReportMarkdown(report, markdownPath) + '\n' + summary,
    { flag: 'wx' }
  )
  await appendEvent(
    state,
    'finalizing_report',
    store.clock.now(),
    'task_review_completed',
    {
      taskId: record.taskId,
      criteriaCompleted: report.criteria.filter((c) => c.status === 'met')
        .length,
      criteriaTotal: report.criteria.length,
      readiness: report.readiness,
      reportId: report.id,
      identity,
      reportPath: file,
    }
  )
  return {
    ...state,
    lastVerificationReportPath: file,
    verificationReadiness: report.readiness,
    taskRevalidationRequired: false,
  }
}
