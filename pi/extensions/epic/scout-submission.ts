import { arr, int, obj } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
const maxExcerptLines = 140
const list = arr(text)
const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
export const scoutContract = contract({
  toolName: 'submit_scout_report',
  description: `Submit repository evidence with up to 15 primary files and 30 excerpts. Each inclusive range must cover the excerpt, including internal blank lines, and span at most ${maxExcerptLines} lines.`,
  maxSubmissions: 3,
  constrainedSampling: false,
  schema: obj({
    epicSummary: text,
    relevantFiles: arr(
      obj({ path: text, purpose: text, symbols: list, reason: text }),
      { maxItems: 15 }
    ),
    codeExcerpts: arr(
      obj({
        path: text,
        startLine: line,
        endLine: line,
        reason: text,
        content: text,
      }),
      { maxItems: 30 }
    ),
    callPaths: list,
    dataFlow: list,
    existingPatterns: list,
    tests: arr(obj({ path: text, relevance: text })),
    verificationCommands: list,
    architectureConstraints: list,
    risks: list,
    uncertainties: arr(obj({ question: text, importance: text })),
  }),
  validate({ codeExcerpts }) {
    const issues: PlanValidationIssue[] = []
    codeExcerpts.forEach(({ path, startLine, endLine, content }, index) => {
      const span = endLine - startLine + 1
      const lines = content.trimEnd().split(/\r?\n/).length
      if (span >= lines && span <= maxExcerptLines) return

      const minimumEnd = startLine + (lines - 1)
      let correction: string
      if (lines > maxExcerptLines)
        correction = `Split or shorten the excerpt to at most ${maxExcerptLines} lines and update its range.`
      else if (span > maxExcerptLines)
        correction = `Reduce the range to at most ${maxExcerptLines} lines while covering the excerpt.`
      else if (!Number.isSafeInteger(minimumEnd))
        correction =
          'Check startLine and use a safe integer range covering the excerpt.'
      else
        correction = `Set endLine to ${minimumEnd} if startLine is correct or adjust the excerpt.`

      const range =
        span < 1 ? 'is reversed' : `covers ${span} line${span === 1 ? '' : 's'}`
      issues.push({
        path: `codeExcerpts[${index}]`,
        code: 'invalid_range',
        received: { startLine, endLine, lines },
        ...(lines <= maxExcerptLines && Number.isSafeInteger(minimumEnd) &&
          { template: { path, startLine, endLine: minimumEnd, content: '<existing excerpt>' } }),
        expected: `a range covering the excerpt with at most ${maxExcerptLines} lines`,
        correction,
        message: `${path} excerpt contains ${lines} line${lines === 1 ? '' : 's'}, but range ${startLine}–${endLine} ${range}. ${correction}`,
      })
    })
    if (issues.length) throw new PlanValidationError(issues)
  },
})
