import { renderPrompt } from './prompt-template.ts'
import type {
  ApprovedCriterion,
  VerificationPlan,
} from './verification-contract.ts'
import { browserActionContracts } from './verification-contract.ts'

export function scenarioPlanningPrompt(
  criteria: ApprovedCriterion[],
  criterionVersion: number,
  scenarioVersion: number
): string {
  const example: VerificationPlan = {
    version: 1,
    criterionVersion: 1,
    criteria: [
      { id: 'example:AC1', text: 'The counter increments when clicked.' },
    ],
    obligations: [
      {
        id: 'example:AC1:O1',
        criterionId: 'example:AC1',
        expected: 'Counter shows 1 after one click.',
        method: 'automated',
        steps: [
          { action: 'click', selector: '#increment', value: '' },
          { action: 'text', selector: '#count', value: '1' },
        ],
      },
    ],
  }
  const methods = [
    {
      id: 'example:AC1:O1',
      criterionId: 'example:AC1',
      expected: 'Build succeeds.',
      method: 'automated',
      command: 'npm run build',
    },
    {
      id: 'example:AC1:O2',
      criterionId: 'example:AC1',
      expected: 'The counter increments.',
      method: 'agent_browser',
    },
    {
      id: 'example:AC1:O3',
      criterionId: 'example:AC1',
      expected: 'Package declares a build script.',
      method: 'static',
      command: `node -e "if(!require('./package.json').scripts.build)process.exit(1)"`,
    },
    {
      id: 'example:AC1:O4',
      criterionId: 'example:AC1',
      expected: 'Appearance matches the subjective design.',
      method: 'human_only',
      reason: 'Requires human aesthetic judgment.',
    },
  ]
  const steps = [
    ...Object.values(browserActionContracts).map((entry) => entry.example),
    { action: 'capture', selector: 'canvas', count: 3, intervalMs: 200 },
  ]
  return renderPrompt('verification-planner', {
    scenarioVersion: String(scenarioVersion),
    criterionVersion: String(criterionVersion),
    criteria: JSON.stringify(criteria),
    example: JSON.stringify(example),
    methodExamples: JSON.stringify(methods),
    stepExamples: JSON.stringify(steps),
  })
}
