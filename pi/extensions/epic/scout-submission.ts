import { arr, int, obj } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { PlanValidationError } from './plan-validation-error.ts'
const list = arr(text)
const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
export const scoutContract = contract({
  toolName: 'submit_scout_report',
  description:
    'Submit repository evidence with up to 15 primary files and 30 excerpts of at most 140 lines each.',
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
    codeExcerpts.forEach(({ startLine, endLine, content }, index) => {
      const count = endLine - startLine + 1
      if (
        count < 1 ||
        count > 140 ||
        content.trimEnd().split(/\r?\n/).length > count
      )
        throw new PlanValidationError([
          {
            path: 'codeExcerpts[' + index + ']',
            code: 'invalid_range',
            message:
              'Use an inclusive range of 1–140 lines covering the excerpt.',
          },
        ])
    })
  },
})
