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
      ? 'Only for images, unnamed measurements or ambiguous evidence. Supply basis, evidenceIds and structured observations for each citation. Copy the short probeId and evidence IDs from the tool output. Map each structured case to its evidence. '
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
            evidenceIds: { type: 'array', items: { type: 'string' } },
            observations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  target: { type: 'string' },
                  targetIdentity: { type: 'string' },
                  evidenceId: { type: 'string' },
                  property: { type: 'string' },
                  value: { type: 'string' },
                },
                required: [
                  'target',
                  'targetIdentity',
                  'evidenceId',
                  'property',
                  'value',
                ],
                additionalProperties: false,
              },
            },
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
            ...(explicit
              ? {
                  evidence: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        key: { type: 'string' },
                        probeId: { type: 'string' },
                        evidenceId: { type: 'string' },
                        property: { type: 'string' },
                      },
                      required: ['key', 'probeId', 'evidenceId', 'property'],
                      additionalProperties: false,
                    },
                  },
                }
              : {}),
          },
          required: ['caseId', 'outcome', ...(explicit ? ['evidence'] : [])],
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
      ...(explicit ? ['basis', 'evidenceIds', 'observations'] : []),
    ],
    additionalProperties: false,
  },
}))
