import {
  arr,
  int,
  lit,
  num,
  obj,
  oneOf,
  opt,
  str,
  union,
  type Properties,
  type Static,
} from '@earendil-works/pi-schema'

const text = str({ pattern: '\\S' })
const integer = (minimum: number) =>
  int({ minimum, maximum: Number.MAX_SAFE_INTEGER })
const measurement = opt(obj({
  caseId: opt(text),
  target: text,
  targetIdentity: text,
  keys: arr(text, { minItems: 1, uniqueItems: true }),
}))
const button = oneOf(['left', 'middle', 'right'])
const coordinate = num({
  minimum: -Number.MAX_VALUE,
  maximum: Number.MAX_VALUE,
})
function action<const A extends string, const P extends Properties>(
  name: A,
  fields: P
) {
  return obj({ action: lit(name), ...fields }, { open: true })
}

/** One registry supplies the action schema, inferred union and prompt examples. */
export const browserActionContracts = {
  click: {
    schema: action('click', { selector: text, value: str() }),
    example: { action: 'click', selector: '#increment', value: '' },
  },
  press: {
    schema: action('press', { selector: text, value: str() }),
    example: { action: 'press', selector: '#input', value: 'Enter' },
  },
  text: {
    schema: action('text', { selector: text, value: str() }),
    example: { action: 'text', selector: '#count', value: '1' },
  },
  visible: {
    schema: action('visible', { selector: text, value: str() }),
    example: { action: 'visible', selector: '#counter', value: 'true' },
  },
  pointer: {
    schema: action('pointer', { x: coordinate, y: coordinate }),
    example: { action: 'pointer', x: 100, y: 120 },
  },
  mouse_down: {
    schema: action('mouse_down', { button }),
    example: { action: 'mouse_down', button: 'left' },
  },
  mouse_up: {
    schema: action('mouse_up', { button }),
    example: { action: 'mouse_up', button: 'left' },
  },
  click_at: {
    schema: action('click_at', { x: coordinate, y: coordinate, button }),
    example: { action: 'click_at', x: 100, y: 120, button: 'left' },
  },
  hold: {
    schema: action('hold', {
      keys: arr(text, { minItems: 1, uniqueItems: true }),
      durationMs: integer(0),
    }),
    example: { action: 'hold', keys: ['ArrowRight', 'Space'], durationMs: 300 },
  },
  resize: {
    schema: action('resize', { width: integer(1), height: integer(1) }),
    example: { action: 'resize', width: 900, height: 900 },
  },
  playwright: {
    schema: action('playwright', { code: text, measurement }),
    example: {
      action: 'playwright',
      code: 'const selector = "body"; await page.locator(selector).waitFor({ timeout: timeoutMs }); return await page.evaluate(s => ({ width: document.querySelector(s).clientWidth }), selector);',
    },
  },
  inspect: {
    schema: action('inspect', { expression: text }),
    example: {
      action: 'inspect',
      expression: "document.querySelector('#game-container') !== null",
    },
  },
  observe: {
    schema: action('observe', { expression: text, measurement }),
    example: {
      action: 'observe',
      expression: 'getComputedStyle(document.body).margin',
    },
  },
  fixture: {
    schema: action('fixture', { expression: text }),
    example: { action: 'fixture', expression: 'window.testFixture.reset()' },
  },
  key_down: {
    schema: action('key_down', { key: text }),
    example: { action: 'key_down', key: 'ArrowRight' },
  },
  key_up: {
    schema: action('key_up', { key: text }),
    example: { action: 'key_up', key: 'ArrowRight' },
  },
  wait: {
    schema: action('wait', { durationMs: integer(0) }),
    example: { action: 'wait', durationMs: 300 },
  },
  capture: {
    schema: action('capture', {
      selector: opt(text),
      count: integer(1),
      intervalMs: integer(0),
    }),
    example: { action: 'capture', count: 1, intervalMs: 0 },
  },
} as const

export const browserStepSchema = union(
  Object.values(browserActionContracts).map((entry) => entry.schema)
)
export const criterionSchema = obj({ id: text, text }, { open: true })
export const verificationMethodSchema = oneOf([
  'automated',
  'agent_browser',
  'static',
  'source_review',
  'project_changes',
  'human_only',
])
export const executionSchema = union([
  obj({ kind: lit('node'), source: text }),
  obj({ kind: lit('shell'), command: text, commandProtocol: lit('verdict-v1') }),
])
export type VerificationExecution = Static<typeof executionSchema>
export const viewportBoundsSchema = obj({
  viewports: arr(obj({ width: integer(1), height: integer(1) }), { minItems: 1, uniqueItems: true }),
  readiness: text,
  stabilization: text,
  observationMs: integer(1),
  tolerancePx: num({ minimum: 0 }),
  temporaryOverflow: oneOf(['allowed', 'forbidden']),
})
export const verificationObligationSchema = obj(
  {
    id: text,
    criterionId: text,
    expected: text,
    method: verificationMethodSchema,
    changeCheck: opt(lit('scope')),
    execution: opt(executionSchema),
    specification: opt(obj({
      target: text,
      setup: text,
      cases: arr(obj({ id: text, input: text }), { minItems: 1 }),
      procedure: arr(text, { minItems: 1 }),
      evidence: arr(text, { minItems: 1, uniqueItems: true }),
    })),
    viewportBounds: opt(viewportBoundsSchema),
    question: opt(text),
    pathHints: opt(arr(text, { minItems: 1, uniqueItems: true })),
    steps: opt(arr(browserStepSchema, { minItems: 1 })),
    reason: opt(str()),
  },
  { open: true }
)
const hintedPaths = opt(arr(text, { uniqueItems: true }))
export const fileHintsSchema = obj({ changed: hintedPaths, unchanged: hintedPaths, new: hintedPaths })
export const verificationPlanSchema = obj(
  {
    version: integer(1),
    criterionVersion: integer(1),
    criteria: arr(criterionSchema),
    fileHints: opt(fileHintsSchema),
    obligations: arr(verificationObligationSchema),
  },
  { open: true }
)

export type BrowserStep = Static<typeof browserStepSchema>
export type ApprovedCriterion = Static<typeof criterionSchema>
export type VerificationMethod = Static<typeof verificationMethodSchema>
export type VerificationObligation = Static<typeof verificationObligationSchema>
export type VerificationPlan = Static<typeof verificationPlanSchema>
