import {
  PlanValidationError,
  type PlanValidationIssue,
} from './plan-validation-error.ts'
import { arr, int, obj, oneOf, opt } from '@earendil-works/pi-schema'
import { contract, text } from './submission-contract.ts'
import { bindSourceRange } from './source-path.ts'

const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const schema = obj({
  results: arr(
    obj({
      obligationId: text,
      outcome: oneOf(['pass', 'fail', 'inconclusive']),
      explanation: text,
      references: opt(arr(obj({ path: text, startLine: line, endLine: line }))),
    }),
    { minItems: 1 }
  ),
})

export function sourceReviewContract(root: string, ids: string[]) {
  const base = contract({
    toolName: 'submit_source_review',
    description:
      'Submit one independent source trace or contradiction per requested obligation, with file and line references. Explain any inconclusive result.',
    schema,
    maxSubmissions: 3,
    constrainedSampling: false,
    validate({ results }) {
      const remaining = new Set(ids)
      const issues: PlanValidationIssue[] = []
      for (const [index, result] of results.entries()) {
        const path = `results[${index}]`
        if (!remaining.delete(result.obligationId))
          issues.push({
            path: path + '.obligationId',
            code: 'unexpected_obligation',
            expected: JSON.stringify(ids),
            correction: 'Use each requested ID once.',
            message:
              'Unexpected or duplicate source obligation: ' +
              result.obligationId,
          })
        if (result.outcome !== 'inconclusive' && !result.references?.length)
          issues.push({
            path: path + '.references',
            code: 'missing_references',
            template: [{ path: '<verified repository path>', startLine: '<first line>', endLine: '<last line>' }],
            message: 'Cite source lines for ' + result.obligationId,
            expected: 'at least one reference',
            correction:
              'Supply path, startLine and endLine for the source trace.',
          })
        for (const [i, ref] of (result.references ?? []).entries()) {
          try {
            bindSourceRange(root, ref)
          } catch (error) {
            if (!(error instanceof Error)) throw error
            issues.push({
              path: `${path}.references[${i}]`,
              code: 'invalid_reference',
              received: ref,
              expected:
                'a readable repository source file and valid inclusive line range',
              correction:
                'Check the relative path and line numbers against the current file.',
              message: error.message,
            })
          }
        }
      }
      if (remaining.size)
        issues.push({
          path: 'results',
          code: 'missing_obligations',
          template: [...remaining].map(obligationId => ({
            obligationId, outcome: '<pass, fail or inconclusive>',
            explanation: '<explain the source trace or gap>',
          })),
          expected: JSON.stringify(ids),
          message: 'Missing source obligations: ' + [...remaining].join(', '),
          correction: 'Add a result for each missing obligation.',
        })
      if (issues.length) throw new PlanValidationError(issues)
    },
  })
  // Both ends must see the same files at submission time.
  base.acknowledgement = ({ results }) => ({
    kind: base.toolName,
    references: results.map((r) =>
      (r.references ?? []).map((ref) => bindSourceRange(root, ref))
    ),
  })
  return base
}
