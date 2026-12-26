import assert from 'node:assert/strict'
import { type TestContext } from 'node:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Model,
  type Api,
} from '@earendil-works/pi-ai'
import {
  type ExtensionAPI,
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent'
import type { AgentOutputCollector } from '../pi/extensions/epic/agents.ts'

export type ScriptedTurn =
  | Record<string, unknown>[]
  | { tool: string; args: Record<string, unknown> }
  | { stopReason: 'stop' | 'length' | 'error' | 'aborted'; text: string }

/** Real Pi lifecycle, deterministic model responses, no provider/network/schema enforcement. */
export async function runSubmissionTool(
  t: TestContext,
  script: ScriptedTurn[],
  toolName: string,
  register: (pi: ExtensionAPI) => void,
  collector: AgentOutputCollector
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'submission-sdk-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  })
  const runtime = await ModelRuntime.create({
    authPath: path.join(root, 'auth.json'),
    modelsPath: null,
    modelsStorePath: path.join(root, 'models'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
  t.mock.method(runtime, 'hasConfiguredAuth', () => true)
  const model = runtime.getModel('openai-codex', 'gpt-5.6-luna')
  assert.ok(model)
  const inputs: Context[] = []
  t.mock.method(
    runtime,
    'streamSimple',
    (
      _model: Model<Api>,
      input: Context,
      options: Parameters<ModelRuntime['streamSimple']>[2]
    ) => {
      const message: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        stopReason: 'toolUse',
        timestamp: Date.now(),
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }
      const result = createAssistantMessageEventStream()
      if (options?.signal?.aborted) {
        message.stopReason = 'aborted'
        message.errorMessage = 'Request aborted by the local submission tool.'
        result.push({ type: 'error', reason: 'aborted', error: message })
        result.end(message)
        return result
      }
      inputs.push(structuredClone(input))
      const args = script[inputs.length - 1]
      assert.ok(args, 'Unexpected additional model request')
      if ('stopReason' in args) {
        message.stopReason = args.stopReason
        message.content = [{ type: 'text', text: args.text }]
        if (args.stopReason === 'error' || args.stopReason === 'aborted') {
          message.errorMessage = args.text
          result.push({
            type: 'error',
            reason: args.stopReason,
            error: message,
          })
        } else {
          result.push({ type: 'done', reason: args.stopReason, message })
        }
        result.end(message)
        return result
      }
      const calls = Array.isArray(args) ? args : [args.args]
      message.content = calls.map((arguments_, index) => ({
        type: 'toolCall',
        id: `call-${inputs.length}-${index}`,
        name: Array.isArray(args) ? toolName : args.tool,
        arguments: JSON.parse(JSON.stringify(arguments_)),
      }))
      result.push({ type: 'done', reason: 'toolUse', message })
      result.end(message)
      return result
    }
  )
  const resourceLoader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [register],
  })
  await resourceLoader.reload()
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    model,
    modelRuntime: runtime,
    thinkingLevel: 'off',
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(root),
    tools: [toolName, ...new Set(script.flatMap(turn => 'tool' in turn ? [turn.tool] : []))],
  })
  t.after(() => session.dispose())
  const hookErrors: string[] = []
  await session.bindExtensions({
    abortHandler: () => {
      void session.abort()
    },
    onError: (error) => {
      hookErrors.push(error.error)
    },
  })
  const errors: string[] = []
  const reminders: string[] = []
  session.subscribe((event) => {
    collector.append(Buffer.from(JSON.stringify(event) + '\n'))
    if (
      event.type === 'entry_appended' &&
      event.entry.type === 'custom_message' &&
      event.entry.customType === 'epic-submission-reminder'
    )
      reminders.push(String(event.entry.content))
    if (event.type === 'tool_execution_end' && event.isError)
      errors.push(JSON.stringify(event.result.content))
  })
  await session.prompt('Submit the result.')
  assert.deepEqual(hookErrors, [])
  return {
    output: collector.finish(),
    requests: inputs.length,
    errors,
    inputs,
    reminders,
  }
}
