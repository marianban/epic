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
  return `Derive independently checkable obligations from frozen approved criteria BEFORE implementation. Read relevant code and dependency contracts, but derive expectations from criteria. Do not change their meaning or invent passing evidence. Do not start a server/browser.
Verify the resulting state rather than repeating setup actions. For dependency installation criteria, check that node_modules and the applicable lockfile are present (for npm: test -d node_modules && test -f package-lock.json). Do not plan npm install, npm ci, or other dependency installation commands; installation belongs to implementation.
Call submit_acceptance_plan with the complete plan as its arguments. Assistant prose cannot submit a plan. Correct validation errors using the same tool within this session. Required fields: version=${scenarioVersion}, criterionVersion=${criterionVersion}, criteria=${JSON.stringify(criteria)}, obligations. Each obligation requires a unique non-empty id, an approved criterionId, expected, and method. Optional fields: command, steps, reason. Represent EVERY criterion; separate combined obligations.
Complete example (illustrative only; use the actual frozen criteria and versions above): ${JSON.stringify(example)}
Method examples (illustrative obligations): ${JSON.stringify(methods)}
Automated obligations require command or steps. Prefer agent_browser for behavior that requires browser exploration or interpretation. For agent_browser, define the required observable behavior in expected. Include useful suggested steps when known; the verifier chooses interactions and measurements against the running application. Any supplied steps are suggestions the verifier may adjust, not frozen assertions. Do not encode incidental representation details such as computed CSS serialization as requirements. Static evidence requires a command independently executed by the verifier. Human-only requires a genuine subjective/access reason.
Browser step examples (use these exact field names): ${JSON.stringify(steps)}
mouse_down/mouse_up require an explicit button (left, middle, or right) at the current pointer position. click_at uses viewport CSS pixel coordinates and an explicit button. hold presses a non-empty list of unique keys together for durationMs, then releases them even on failure/cancellation. Do not overlap hold keys with keys already held by key_down; use key_down/key_up when measurements must occur during a hold. Holds share the per-wait duration cap and remaining deadline. resize changes the actual viewport on the same page. For interactions without a predefined action, playwright runs an async JavaScript body with page (the runtime-owned Playwright Page) and timeoutMs (remaining budget); return JSON-serializable measurements. Use the supplied page only, await all work, and do not launch/close browsers, contexts, or pages. Use capture steps for image evidence. Page expressions run inside the webpage and cannot access Playwright; do not use window.resizeTo or synthetic resize events to test viewport resizing.
Automated browser scenarios require an assertion: text asserts exact text; visible asserts visibility; inspect must return true. observe returns diagnostic values without asserting success. The agent_browser verifier chooses assertions at execution time and may inspect observations and correct probes while preserving expected behavior. Fixtures may establish state, never bypass the interaction under test. {"inspect":"..."} is INVALID; use {"action":"inspect","expression":"..."}.`
}
