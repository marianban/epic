const AsyncFunction = Object.getPrototypeOf(async () => undefined)
  .constructor as new (
  ...args: string[]
) => (
  fs: typeof import('node:fs'),
  path: typeof import('node:path')
) => Promise<unknown>

export function compileNodeCheck(source: string) {
  return new AsyncFunction('fs', 'path', source)
}
