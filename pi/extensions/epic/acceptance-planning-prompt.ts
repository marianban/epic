import {
  executionInstructions,
  validationInstructions,
} from './verification-runtime.ts'
import { renderPrompt } from './prompt-template.ts'
import type { ApprovedCriterion } from './verification-contract.ts'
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

export function scenarioPlanningPrompt(criteria: ApprovedCriterion[]): string {
  const methods = [
    {
      criterionId: 'example:AC1',
      expected: 'All changes are relevant to the task.',
      method: 'project_changes',
    },
    {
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
      criterionId: 'example:AC1',
      expected:
        'In every case abs(left + width / 2 - viewportWidth / 2) <= 2 CSS pixels.',
      target: 'Rendered panel',
      setup: 'Start each case at 1024×768 and wait for the panel to appear.',
      cases: ['Resize to 1280×720', 'Resize to 375×667'],
      procedure: [
        'Wait for identical rendered bounds on two consecutive frames.',
        'Compute the absolute horizontal offset from the actual viewport center in CSS pixels.',
      ],
      evidence: ['actualViewport', 'firstBounds', 'secondBounds', 'offsetPx'],
      method: 'agent_browser',
    },
    {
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
      criterionId: 'example:AC1',
      method: 'source_review',
      expected: 'Both initial positions derive from the container dimensions.',
      question:
        'Trace container dimensions through any helpers to both initial positions.',
      pathHints: ['src/layout.js'],
    },
    {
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
    criteria: JSON.stringify(criteria),
    methodExamples: JSON.stringify(methods),
    stepExamples: JSON.stringify(steps),
  })
}
