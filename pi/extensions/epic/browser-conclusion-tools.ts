import { findingsSchema } from './browser-findings.ts'
const suspectedFailureSchema = {
  type: 'object',
  properties: {
    contradiction: { type: 'string' },
    uncertainty: { type: 'string' },
    confirmationCheck: { type: 'string' },
  },
  required: ['contradiction', 'uncertainty', 'confirmationCheck'],
  additionalProperties: false,
} as const

const judgmentInstructions =
  'Explain the outcome and limitations. A pass covers all planned cases. Otherwise give caseResults for each structured case. Include gap only for inconclusive and suspectedFailure only for likely-fail. Check for counter-evidence in selfCheck. A pass requires wouldPassIfBroken=false. For motion use basis motion, temporalComparison and two timed measurements of the same target and property in one probe. Explain separateExecutions when combining fresh pages. On rejection, address every issue in the returned list before resubmitting.'

export const conclusionTools = [false, true].map((explicit) => ({
  name: explicit ? 'browser_conclude_explicit' : 'browser_conclude',
  label: explicit
    ? 'Conclude with explicit citations'
    : 'Conclude browser verification',
  description:
    (explicit
      ? 'Only for images, unnamed measurements or ambiguous evidence. Supply basis and findings. Describe the distinguishing target once or per finding. Each finding cites one image or observation by short ref, key and observed value. Use each ref and key once per target. Set property when the measured property differs from the key, keeping it consistent across timed samples. Use approved keys and list caseIds for multi-case plans. Set caseIds to [] for context that counts toward no case. Use one finding per timed sample. The runtime binds probes and case evidence. '
      : 'Default for named measurements. Submit your judgment only. The runtime cites every named sample and binds it to its case. For visual or ambiguous evidence use browser_conclude_explicit. ') +
    judgmentInstructions,
  parameters: {
    type: 'object',
    properties: {
      obligationId: { type: 'string' },
      outcome: {
        type: 'string',
        enum: ['pass', 'fail', 'likely-fail', 'inconclusive'],
      },
      gap: {
        type: 'string',
        enum: ['blocked', 'not_attempted', 'inconclusive'],
      },
      explanation: { type: 'string' },
      ...(explicit
        ? {
            target: { type: 'string', pattern: '\\S' },
            findings: findingsSchema,
          }
        : {}),
      caseResults: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            caseId: { type: 'string' },
            outcome: {
              type: 'string',
              enum: ['pass', 'fail', 'likely-fail', 'inconclusive'],
            },
            gap: { type: 'string' },
            suspectedFailure: suspectedFailureSchema,
          },
          required: ['caseId', 'outcome'],
          additionalProperties: false,
        },
      },
      selfCheck: {
        type: 'object',
        properties: {
          alternativeExplanation: { type: 'string' },
          counterEvidence: { type: 'string' },
          wouldPassIfBroken: { type: 'boolean' },
          reasoning: { type: 'string' },
        },
        required: [
          'alternativeExplanation',
          'counterEvidence',
          'wouldPassIfBroken',
          'reasoning',
        ],
        additionalProperties: false,
      },
      suspectedFailure: suspectedFailureSchema,
      limitations: { type: 'array', items: { type: 'string' } },
      basis: {
        type: 'string',
        enum: explicit
          ? ['observations', 'visual', 'motion']
          : ['observations', 'motion'],
      },
      separateExecutions: { type: 'string' },
      temporalComparison: { type: 'string' },
    },
    required: [
      'obligationId',
      'outcome',
      'explanation',
      'selfCheck',
      'limitations',
      ...(explicit ? ['basis', 'findings'] : []),
    ],
    additionalProperties: false,
  },
}))
