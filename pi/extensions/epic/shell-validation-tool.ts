import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { arr, obj, opt, str, type Static } from '@earendil-works/pi-schema'
import { shellSyntaxError, shellSyntaxTimeoutMs } from './shell-syntax.ts'

export const shellValidationToolName = 'validate_shell_command'
const text = str({ pattern: '\\S' })

const parameters = obj({
  command: opt(text),
  commands: opt(
    arr(obj({ id: text, command: text }), { minItems: 1, maxItems: 64 })
  ),
})

export function registerShellValidationTool(pi: ExtensionAPI): void {
  pi.registerTool({
    name: shellValidationToolName,
    label: 'Validate shell syntax',
    description:
      'Parse one command or a batch of {id, command} entries with /bin/sh -n without execution. Supply exactly one of command or commands. Does not check embedded code or consume submission attempts.',
    parameters,
    async execute(
      _callId,
      { command, commands }: Static<typeof parameters>,
      signal
    ) {
      const entries =
        command === undefined ? commands : [{ id: 'command', command }]
      if (!entries || (command !== undefined && commands !== undefined))
        throw new Error('Supply exactly one of command or commands.')
      if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
        throw new Error('Each command must have a unique ID.')
      const results = entries.map(({ id, command }) => {
        signal?.throwIfAborted()
        const message = shellSyntaxError(command, shellSyntaxTimeoutMs)
        return message
          ? { id, valid: false, code: 'invalid_shell_syntax', message }
          : { id, valid: true }
      })
      const details = {
        valid: results.every((result) => result.valid),
        results,
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(details) }],
        details,
      }
    },
  })
}
