import { resolveGitCommit } from './git-checkpoints.ts'
import { resolveBrowserIdentity } from './browser-discovery.ts'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { VerificationDependencies } from './verification-runner.ts'
import type {
  VerificationCycle,
  VerificationPlan,
  VerificationStage,
} from './verification-types.ts'

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function fileDigest(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function missingFile(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT') throw error
  return undefined
}

// Include ignored deliverables and untracked files. Run output changes on every write.
export async function verificationInputs(
  cycle: VerificationCycle,
  approved: VerificationPlan,
  dependencies: VerificationDependencies
) {
  const { state } = cycle
  const files = createHash('sha256')
  async function visit(directory: string) {
    const entries = await fs.readdir(
      path.join(state.repositoryRoot, directory),
      { withFileTypes: true }
    )
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = path.join(directory, entry.name)
      if (relative === '.git' || relative === '.pi/epics') continue
      const file = path.join(state.repositoryRoot, relative)
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        await visit(relative)
        continue
      }
      const stat = await fs.lstat(file)
      files.update(
        JSON.stringify([
          relative,
          stat.mode,
          stat.size,
          entry.isFile() ? undefined : stat.mtimeMs,
          entry.isSymbolicLink() ? await fs.readlink(file) : undefined,
        ])
      )
      if (entry.isFile()) files.update(await fileDigest(file))
      if (entry.isDirectory()) {
        for (const name of ['.package-lock.json', '.modules.yaml']) {
          const lock = path.join(file, name)
          const hash = await fileDigest(lock).catch(missingFile)
          if (hash !== undefined) files.update(hash)
        }
      }
    }
  }
  await visit('')
  return digest([
    files.digest('hex'),
    state.repositoryRoot,
    state.taskBaselineSha,
    state.taskBaselineSha &&
      (await resolveGitCommit(state.repositoryRoot, 'HEAD')),
    state.approvedTaskHeadSha,
    state.tasks?.[state.currentTaskIndex],
    state.approvedPlanHash,
    state.planRevision,
    state.devServer,
    state.implementationAttempt,
    cycle.candidateRevision,
    cycle.kind,
    cycle.target,
    ...(cycle.additionalTargets ? [cycle.additionalTargets] : []),
    cycle.repairInvocationId,
    cycle.humanPasses,
    approved,
    cycle.plan,
    process.platform,
    process.arch,
    process.versions,
    Object.entries(process.env).sort(),
    dependencies.executablePath,
    dependencies.maxOutputBytes,
    dependencies.browserProbeLimits,
  ])
}

function stageDigest(
  cycle: VerificationCycle,
  stages: VerificationStage[],
  files: Record<string, string>
) {
  return digest([
    cycle.identity,
    cycle.attempt,
    cycle.plan,
    cycle.candidateRevision,
    cycle.kind,
    cycle.target,
    ...(cycle.additionalTargets ? [cycle.additionalTargets] : []),
    cycle.repairInvocationId,
    cycle.humanPasses,
    stages,
    files,
    cycle.fast,
    stages.includes('full') && cycle.full,
    stages.includes('smoke') && cycle.smoke,
    stages.includes('checks') &&
      cycle.evidence.filter(
        (e) => !['source_review', 'agent_browser'].includes(e.method)
      ),
    stages.includes('observations') && [
      cycle.probes,
      cycle.evidence.filter((e) => e.method === 'agent_browser'),
    ],
    stages.includes('validation') && cycle.evidence,
    stages.includes('evidence_review') && cycle.evidenceReviews,
    stages.includes('semantic_review') && cycle.review,
  ])
}

export async function checkpointStage(
  cycle: VerificationCycle,
  stage: VerificationStage
) {
  const checkpoint = cycle.checkpoint
  if (!checkpoint || !cycle.activity)
    throw new Error('Missing verification checkpoint.')
  const paths = new Set([
    ...cycle.artifacts,
    ...cycle.evidence.flatMap((e) => [
      ...e.artifacts,
      ...(e.attachments ?? []),
    ]),
  ])
  if (cycle.smoke?.screenshotPath) paths.add(cycle.smoke.screenshotPath)
  const files = { ...checkpoint.artifacts }
  for (const file of paths) {
    if (!Object.hasOwn(files, file)) files[file] = await fileDigest(file)
  }
  const stages = [...checkpoint.stages]
  if (stage === 'semantic_review' && cycle.activity.evidence_review === 'fresh' &&
      !stages.includes('evidence_review'))
    stages.push('evidence_review')
  stages.push(stage)
  cycle.checkpoint = {
    inputs: checkpoint.inputs,
    stages,
    artifacts: files,
    digest: stageDigest(cycle, stages, files),
  }
  cycle.activity[stage] = 'fresh'
}

export async function resumeCycle(
  previous: VerificationCycle | undefined,
  fresh: VerificationCycle,
  inputs: string
) {
  fresh.checkpoint = { inputs, stages: [], artifacts: {}, digest: '' }
  fresh.activity = {}
  if (
    !previous ||
    previous.completed ||
    previous.invalidated ||
    !previous.checkpoint?.stages.length
  )
    return fresh
  if (!(await validCheckpoint(previous, inputs))) return fresh
  const { stages } = previous.checkpoint
  previous.interruptions ??= []
  previous.interruptions.push({
    activity: previous.activity ?? {},
    diagnostics: previous.problems.map((p) => p.message),
  })
  previous.activity = Object.fromEntries(
    stages.map((stage) => [stage, 'reused'])
  )
  previous.problems = previous.problems.filter((problem) => {
    switch (problem.stage) {
      case 'interruption':
        return false
      case 'browser_smoke':
        return stages.includes('smoke') || stages.includes('observations')
      case 'browser_setup':
      case 'browser_exploration':
        return stages.includes('observations')
      case 'obligation': {
        const source = previous.plan?.obligations.some(
          (o) =>
            o.method === 'source_review' && problem.obligationIds.includes(o.id)
        )
        return stages.includes(source ? 'validation' : 'checks')
      }
      default:
        return stages.includes(problem.stage)
    }
  })
  if (!stages.includes('observations')) {
    previous.evidence = stages.includes('checks')
      ? previous.evidence.filter(
          (e) => e.method !== 'agent_browser' && e.method !== 'source_review'
        )
      : []
    if (!stages.includes('smoke')) {
      delete previous.smoke
      delete previous.browserOpened
    }
    delete previous.probes
  } else if (!stages.includes('validation')) {
    previous.evidence = previous.evidence.filter(
      (e) => e.method !== 'source_review'
    )
  }
  return previous
}

export async function validCheckpoint(
  previous: VerificationCycle,
  inputs: string
) {
  if (!previous.checkpoint) {
    previous.invalidated = 'No checkpoint available to validate completed work.'
    return false
  }
  const { checkpoint } = previous
  const { stages, artifacts } = checkpoint
  if (
    inputs !== checkpoint.inputs ||
    stageDigest(previous, stages, artifacts) !== checkpoint.digest
  ) {
    previous.invalidated =
      'Candidate, environment, plan or checkpoint changed during interruption.'
    return false
  }
  if (previous.smoke && stages.includes('smoke')) {
    const browser = await resolveBrowserIdentity(
      previous.smoke.browser?.executablePath
    )
    if (digest(browser) !== digest(previous.smoke.browser)) {
      previous.invalidated = 'Browser environment changed during interruption.'
      return false
    }
  }
  for (const [file, hash] of Object.entries(artifacts)) {
    const stat = await fs.lstat(file).catch(missingFile)
    if (!stat?.isFile() || (await fileDigest(file).catch(missingFile)) !== hash) {
      previous.invalidated = 'Missing or changed verification artifact: ' + file
      return false
    }
  }
  return true
}
