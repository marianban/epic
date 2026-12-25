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
      for (const result of results) {
        if (!remaining.delete(result.obligationId))
          throw new Error(
            'Unexpected or duplicate source obligation: ' + result.obligationId
          )
        if (result.outcome !== 'inconclusive' && !result.references?.length)
          throw new Error('Cite source lines for ' + result.obligationId)
        for (const ref of result.references ?? []) bindSourceRange(root, ref)
      }
      if (remaining.size)
        throw new Error(
          'Missing source obligations: ' + [...remaining].join(', ')
        )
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
