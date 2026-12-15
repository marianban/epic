import { Script } from 'node:vm'

// Only literal shell arguments. Leave interpolation and compound commands to runtime.
export function regexSyntaxError(command: string): string | undefined {
  const match =
    /^node\s+(?:-e|--eval)\s+(?:'([^']*)'|"((?:[^"$`\\]|\\[\s\S])*)")$/.exec(
      command.trim()
    )
  if (!match) return
  const source =
    match[1] ??
    match[2].replace(/\\(["$`\\]|\n)/g, (_, c: string) => (c === '\n' ? '' : c))
  try {
    // Compile only. Node eval can also accept module syntax, so report only regex errors.
    new Script(source)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    if (/regular expression/i.test(error.message)) return error.message
  }
}
