import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function renderPrompt(
  name: string,
  values: Readonly<Record<string, string>>
): string {
  const templatePath = fileURLToPath(
    new URL(`../../prompts/${name}.md`, import.meta.url)
  )
  let template: string
  try {
    template = readFileSync(templatePath, 'utf8')
  } catch (cause) {
    throw new Error(`Cannot read Epic prompt template ${templatePath}`, { cause })
  }

  return template
    .replace(/\r?\n$/, '')
    .replace(/\{\{([a-z][a-zA-Z0-9]*)\}\}/g, (_, token: string) => {
      const value = values[token]
      if (!Object.hasOwn(values, token) || typeof value !== 'string') {
        throw new Error(
          `Missing value for {{${token}}} in Epic prompt template ${templatePath}`
        )
      }
      return value
    })
}
