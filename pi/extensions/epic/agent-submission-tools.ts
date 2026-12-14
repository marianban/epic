import { readFile } from 'node:fs/promises'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  checkSubmissionRole,
  resolveSubmission,
  type SubmissionContext,
} from './submission-invocation.ts'
import { registerSubmissionTool } from './submission-tools.ts'

export default async function agentSubmissionTools(pi: ExtensionAPI) {
  const file = process.env.PI_EPIC_SUBMISSION_CONTEXT
  const role = process.env.PI_EPIC_ROLE
  if (!file || !role) throw new Error('Missing agent submission context.')
  const context: SubmissionContext = JSON.parse(await readFile(file, 'utf8'))
  checkSubmissionRole(role, context)
  registerSubmissionTool(pi, resolveSubmission(context))
}
