import {
  executionInstructions,
  validationInstructions,
} from './verification-runtime.ts'
import { renderPrompt } from './prompt-template.ts'
import type {
  ApprovedCriterion,
  VerificationPlan,
} from './verification-contract.ts'
import { browserActionContracts } from './verification-contract.ts'

function requiredJsonExample(file: string, assertion: string) {
  return `let raw, data
try { raw = fs.readFileSync('${file}', 'utf8') }
catch (error) {
  if (error.code !== 'ENOENT') throw error
  return {passed:false, observation:'Missing ${file}'}
}
try { data = JSON.parse(raw) }
catch (error) {
  if (!(error instanceof SyntaxError)) throw error
  return {passed:false, observation:'Malformed ${file}'}
}
${assertion}`
}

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
      id: 'example:AC1:O5',
      criterionId: 'example:AC1',
      expected: '.gitignore is unchanged.',
      method: 'project_changes',
      changeCheck: 'unchanged',
      paths: ['.gitignore'],
    },
    {
      id: 'example:AC1:O6',
      criterionId: 'example:AC1',
      expected: 'All changes are relevant to the task.',
      method: 'project_changes',
      changeCheck: 'scope',
    },
    {
      id: 'example:AC1:O1',
      criterionId: 'example:AC1',
      expected: 'The counter starts at zero.',
      method: 'automated',
      execution: {
        kind: 'node',
        source: requiredJsonExample(
          'counter.json',
          "return {passed:data?.initialCount===0, observation:'Initial count '+data?.initialCount}"
        ),
      },
    },
    {
      id: 'example:AC1:O2',
      criterionId: 'example:AC1',
      expected: 'In every case abs(left + width / 2 - viewportWidth / 2) <= 2 CSS pixels.',
      specification: {
        target: 'Rendered game canvas',
        setup: 'Start each case at 1024×768 and wait for the playable scene.',
        cases: [{ id: 'desktop', input: 'Resize to 1280×720' }, { id: 'mobile', input: 'Resize to 375×667' }],
        procedure: ['Wait for identical rendered bounds on two consecutive frames.', 'Compute the absolute horizontal offset from the actual viewport center in CSS pixels.'],
        evidence: ['actualViewport', 'firstBounds', 'secondBounds', 'offsetPx'],
      },
      method: 'agent_browser',
    },
    {
      id: 'example:AC1:O3',
      criterionId: 'example:AC1',
      expected: 'Package declares a build script.',
      method: 'static',
      execution: {
        kind: 'node',
        source: requiredJsonExample(
          'package.json',
          "const build=data?.scripts?.build; return {passed:!!build, observation:'Build script '+build}"
        ),
      },
    },
    {
      id: 'example:AC1:O7',
      criterionId: 'example:AC1',
      method: 'source_review',
      expected: 'Both initial positions derive from active scene dimensions.',
      question:
        'Trace Scale Manager dimensions through any helpers to both paddle and ball placement.',
      pathHints: ['src/GameScene.js'],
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
    executionInstructions,
    validationInstructions,
    scenarioVersion: String(scenarioVersion),
    criterionVersion: String(criterionVersion),
    criteria: JSON.stringify(criteria),
    example: JSON.stringify(example),
    methodExamples: JSON.stringify(methods),
    stepExamples: JSON.stringify(steps),
  })
}
