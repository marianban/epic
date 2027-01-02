import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
import { CANONICAL_AGENT_ROLE_ORDER } from '../pi/extensions/epic/agent-profiles.ts'
import type { SubmissionContext } from '../pi/extensions/epic/submission-invocation.ts'
import { runAgent } from '../pi/extensions/epic/agents.ts'
import { quoteProcessInvocation } from '../pi/extensions/epic/execution-sandbox.ts'

function submission(role: string): SubmissionContext | undefined {
  switch (role) {
    case 'scout':
      return { kind: 'scout_report' }
    case 'planner':
      return { kind: 'plan', mode: 'draft', scoutRound: 1, maxScoutRounds: 3 }
    case 'plan-reviewer':
      return { kind: 'plan', mode: 'revision', current: 'R: Review' }
    case 'verification-plan-reviewer':
      return { kind: 'acceptance_plan_review', scope: { mode: 'initial', ids: ['AC1:O1'] } }
    case 'reviewer':
      return { kind: 'review', context: { findings: [], targetId: undefined } }
    case 'task-planner':
      return {
        kind: 'task_plan',
        availableChecks: [],
        finalAvailableChecks: [],
        maxSubmissions: 3,
      }
  }
}

test('every agent role uses the sandbox and propagates sandbox failures', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-sandbox-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const prompt = path.join(root, 'prompt.md')
  await fs.writeFile(prompt, 'Test agent')
  t.mock.method(SandboxManager, 'checkDependencies', () => ({
    errors: [],
    warnings: [],
  }))
  t.mock.method(SandboxManager, 'initialize', async () => undefined)
  t.mock.method(SandboxManager, 'isSandboxingEnabled', () => true)
  t.mock.method(SandboxManager, 'reset', async () => undefined)
  const wrap = t.mock.method(SandboxManager, 'wrapWithSandbox', async () =>
    quoteProcessInvocation(process.execPath, [
      '-e',
      `
      if (process.env.PI_EPIC_ROLE === 'implementer') {
        if (process.env.PI_EPIC_BROWSER_SMOKE !== 'false') process.exit(1);
        const call = {toolName:'submit_implementation',toolCallId:'call'};
        console.log(JSON.stringify({...call,type:'tool_execution_start',args:{summary:'Done',checks:[]}}));
        console.log(JSON.stringify({...call,type:'tool_execution_end',isError:false,result:{details:{kind:'implementation_submission'}}}));
      }
      if (process.env.PI_EPIC_SANDBOX !== '1') process.exit(1);
      console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text:process.env.PI_EPIC_ROLE}]}}));
    `,
    ])
  )
  for (const role of CANONICAL_AGENT_ROLE_ORDER) {
    const profile = {
      role,
      systemPromptPath: prompt,
      tools: [],
      readOnly: role !== 'implementer',
    }
    const options = {
      agentRunDirectory: root,
      timeoutMs: 5000,
      submission: submission(role),
      browserSmoke: role === 'implementer' ? false : undefined,
      ...(role === 'verification-planner'
        ? {
            acceptancePlan: {
              criteria: [],
              criterionVersion: 1,
              scenarioVersion: 1,
              maxSubmissions: 1,
            },
          }
        : {}),
    }
    const result = await runAgent(root, role, 'Test', options, profile)
    assert.equal(result.exitCode, options.submission ? 1 : 0, role)
    if (options.submission)
      assert.match(result.failureReason ?? '', /without a successful submit_/)
    assert.equal(result.output, role)
  }
  assert.equal(wrap.mock.callCount(), CANONICAL_AGENT_ROLE_ORDER.length)
  wrap.mock.mockImplementation(async () => {
    throw new Error('Sandbox unavailable')
  })
  for (const role of CANONICAL_AGENT_ROLE_ORDER) {
    await assert.rejects(
      runAgent(
        root,
        role,
        'Test',
        {
          agentRunDirectory: root,
          timeoutMs: 5000,
          submission: submission(role),
          browserSmoke: role === 'implementer' ? false : undefined,
          ...(role === 'verification-planner'
            ? {
                acceptancePlan: {
                  criteria: [],
                  criterionVersion: 1,
                  scenarioVersion: 1,
                  maxSubmissions: 1,
                },
              }
            : {}),
        },
        {
          role,
          systemPromptPath: prompt,
          tools: [],
          readOnly: role !== 'implementer',
        }
      ),
      /Sandbox unavailable/
    )
  }
})

test('planner invocation collects a successful tool-only submission after a provider retry', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-planner-wire-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const prompt = path.join(root, 'prompt.md')
  await fs.writeFile(prompt, 'Submit the plan using the tool.')
  t.mock.method(SandboxManager, 'checkDependencies', () => ({
    errors: [],
    warnings: [],
  }))
  t.mock.method(SandboxManager, 'initialize', async () => undefined)
  t.mock.method(SandboxManager, 'isSandboxingEnabled', () => true)
  t.mock.method(SandboxManager, 'reset', async () => undefined)
  t.mock.method(
    SandboxManager,
    'wrapWithSandbox',
    async (invocation: string) => {
      assert.match(invocation, /acceptance-planner-tools.ts/)
      assert.match(invocation, /inspect_project_changes/)
      assert.match(invocation, /validate_shell_command/)
      assert.match(invocation, /add_obligation,replace_obligation,remove_obligation,set_file_hints,submit_acceptance_plan/)
      return quoteProcessInvocation(process.execPath, [
        '-e',
        `
      const fs = require('node:fs');
      const context = JSON.parse(fs.readFileSync(process.env.PI_EPIC_ACCEPTANCE_CONTEXT, 'utf8'));
      const plan = {version:context.scenarioVersion,criterionVersion:context.criterionVersion,criteria:context.criteria,obligations:[]};
      const emit = x => console.log(JSON.stringify(x));
      emit({type:'message_end',message:{role:'assistant',content:[],stopReason:'error',errorMessage:'429 rate limit'}});
      emit({type:'auto_retry_end',success:true,attempt:1});
      emit({type:'message_end',message:{role:'assistant',content:[{type:'toolCall',id:'call',name:'submit_acceptance_plan',arguments:{}}],stopReason:'toolUse'}});
      emit({type:'tool_execution_start',toolName:'submit_acceptance_plan',toolCallId:'call',args:{}});
      emit({type:'tool_execution_end',toolName:'submit_acceptance_plan',toolCallId:'call',isError:false,result:{details:{kind:'acceptance_plan_submission',plan}}});
    `,
      ])
    }
  )
  const submissions: number[] = []
  const result = await runAgent(
    root,
    'verification-planner',
    'Plan',
    {
      agentRunDirectory: root,
      timeoutMs: 5000,
      acceptancePlan: {
        criteria: [],
        criterionVersion: 2,
        scenarioVersion: 3,
        maxSubmissions: 1,
      },
      onPlanSubmission: async (_submission, attempt, stdoutLogPath) => {
        assert.match(stdoutLogPath, /stdout.log$/)
        await new Promise((resolve) => setImmediate(resolve))
        submissions.push(attempt)
      },
    },
    {
      role: 'verification-planner',
      systemPromptPath: prompt,
      tools: ['read'],
      readOnly: true,
    }
  )
  assert.equal(result.exitCode, 0)
  assert.equal(result.failureReason, undefined)
  assert.deepEqual(submissions, [1])
  assert.equal(result.acceptancePlan?.plan?.version, 3)
  assert.equal(result.acceptancePlan?.plan?.criterionVersion, 2)
})

test('read-only planner receives cached skill directories and required reading', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'planner-skills-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const prompt = path.join(root, 'prompt.md')
  await fs.writeFile(prompt, 'Plan the game.')
  const directory = path.join(root, 'cached skills')
  const core = path.join(directory, 'phaser4-core/SKILL.md')
  t.mock.method(SandboxManager, 'checkDependencies', () => ({
    errors: [],
    warnings: [],
  }))
  t.mock.method(SandboxManager, 'initialize', async () => undefined)
  t.mock.method(SandboxManager, 'isSandboxingEnabled', () => true)
  t.mock.method(SandboxManager, 'reset', async () => undefined)
  const wrap = t.mock.method(
    SandboxManager,
    'wrapWithSandbox',
    async (invocation: string) => {
      assert.ok(invocation.includes(`'--skill' '${directory}'`))
      const file = /'--append-system-prompt' '([^']+)'/.exec(invocation)?.[1]
      assert.ok(file)
      const instructions = await fs.readFile(file, 'utf8')
      assert.match(instructions, /Plan the game\./)
      assert.match(instructions, /phaser@4\.3\.0/)
      assert.ok(instructions.includes(core))
      return quoteProcessInvocation(process.execPath, ['-e', 'process.exit(0)'])
    }
  )
  await runAgent(
    root,
    'planner',
    'Plan',
    {
      agentRunDirectory: root,
      timeoutMs: 5000,
      submission: submission('planner'),
      packageSkills: [
        { spec: 'phaser@4.3.0', directory, requiredFiles: [core] },
      ],
    },
    {
      role: 'planner',
      systemPromptPath: prompt,
      tools: ['read'],
      readOnly: true,
    }
  )
  assert.equal(wrap.mock.callCount(), 1)
})

test('reviewer subprocess exposes only the requested tool and overrides stale local instructions', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'review-submission-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, '.pi', 'agents'), { recursive: true })
  const systemPromptPath = '.pi/agents/reviewer.md'
  await fs.writeFile(path.join(root, systemPromptPath), 'Return JSON only.')
  t.mock.method(SandboxManager, 'checkDependencies', () => ({
    errors: [],
    warnings: [],
  }))
  t.mock.method(SandboxManager, 'initialize', async () => undefined)
  t.mock.method(SandboxManager, 'isSandboxingEnabled', () => true)
  t.mock.method(SandboxManager, 'reset', async () => undefined)
  const context = { findings: [], targetId: undefined }
  const cases: SubmissionContext[] = [
    { kind: 'review', context },
    { kind: 'browser_evidence_review', context, ids: ['a'], cases: [] },
  ]
  let index = 0
  t.mock.method(
    SandboxManager,
    'wrapWithSandbox',
    async (invocation: string) => {
      const tool = 'submit_' + cases[index++].kind
      assert.deepEqual(invocation.match(/submit_\w+/g), [tool])
      const file = /'--append-system-prompt' '([^']+)'/.exec(invocation)?.[1]
      assert.ok(file)
      const instructions = await fs.readFile(file, 'utf8')
      assert.ok(
        instructions.indexOf(tool) > instructions.indexOf('Return JSON only.')
      )
      return quoteProcessInvocation(process.execPath, [
        '-e',
        `
 const input=JSON.parse(require('node:fs').readFileSync(process.env.PI_EPIC_SUBMISSION_CONTEXT,'utf8'))
 const call={toolName:'submit_'+input.kind,toolCallId:'1'}
 const result={passed:true,summary:'Done',findings:[],reconciliation:[],acceptanceCriteria:[]}
 const args=input.kind==='review'?result:{result,inspectedObligationIds:input.ids,caseInspections:[],limitations:[]}
 console.log(JSON.stringify({...call,type:'tool_execution_start',args}))
 console.log(JSON.stringify({...call,type:'tool_execution_end',isError:false,result:{details:{kind:call.toolName}}}))
 `,
      ])
    }
  )
  for (const submission of cases) {
    const result = await runAgent(
      root,
      'reviewer',
      'Review',
      { agentRunDirectory: root, submission, timeoutMs: 5000 },
      { role: 'reviewer', systemPromptPath, tools: ['read'], readOnly: true }
    )
    assert.equal(result.exitCode, 0)
    assert.equal(result.submission?.kind, submission.kind)
  }
})
