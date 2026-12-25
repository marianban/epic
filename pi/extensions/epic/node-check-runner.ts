import fs from 'node:fs'
import path from 'node:path'
import { compileNodeCheck } from './node-check-compiler.ts'

const body = compileNodeCheck(fs.readFileSync(0, 'utf8'))
const value = await body(fs, path).catch((error: NodeJS.ErrnoException) => {
  if (error?.code === 'EACCES' || error?.code === 'EPERM')
    fs.writeFileSync(3, JSON.stringify({ accessError: error.code }))
  throw error
})
if (
  !value ||
  typeof value !== 'object' ||
  Array.isArray(value) ||
  !Object.hasOwn(value, 'passed') ||
  !Object.hasOwn(value, 'observation') ||
  Reflect.ownKeys(value).length !== 2
)
  throw new Error('Expected exactly {passed, observation}.')
const { passed, observation } = value as Record<string, unknown>
if (
  typeof passed !== 'boolean' ||
  typeof observation !== 'string' ||
  !observation.trim()
)
  throw new Error('Invalid Node check result.')
if (process.exitCode !== undefined && Number(process.exitCode) !== 0)
  throw new Error('Unexpected exit code from Node check.')
fs.writeFileSync(3, JSON.stringify({ passed, observation }))
