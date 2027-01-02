import { arr, compile, obj, opt, str } from '@earendil-works/pi-schema'
import {
  browserStepSchema,
  viewportBoundsSchema,
  executionSchema,
  fileHintsSchema,
  verificationMethodSchema,
  type VerificationPlan,
} from './verification-contract.ts'
import { validateDraft, validateSubmittedPlan } from './verification-plan.ts'
import type { AcceptancePlanContext } from './acceptance-plan-session.ts'

const text = str({ pattern: '\\S' })
const list = arr(text, { minItems: 1 })
const fields = {
  expected: text,
  method: verificationMethodSchema,
  viewportBounds: opt(viewportBoundsSchema),
  execution: opt(executionSchema),
  steps: opt(arr(browserStepSchema, { minItems: 1 })),
  question: opt(text),
  pathHints: opt(list),
  reason: opt(text),
  target: opt(text),
  setup: opt(text),
  cases: opt(arr(text, { minItems: 1, uniqueItems: true })),
  procedure: opt(list),
  evidence: opt(list),
}
export const draftTools = {
  add_obligation: {
    schema: obj({ criterionId: text, ...fields }),
    description:
      'Add one check for an approved criterion. Returns its assigned ID. For general agent_browser checks supply target, setup, cases (strings), procedure and evidence. Explicit containment can use viewportBounds alone.',
  },
  replace_obligation: {
    schema: obj({ id: text, ...fields }),
    description:
      'Replace one check by ID, preserving its criterion. Provide the complete replacement check.',
  },
  remove_obligation: {
    schema: obj({ id: text }),
    description:
      'Remove one check by ID. Every approved criterion must still be covered at submission.',
  },
  set_file_hints: {
    schema: fileHintsSchema,
    description:
      'Replace optional plan-level file predictions. Use {} to clear them.',
  },
}
export type DraftTool = keyof typeof draftTools
export const draftToolNames = Object.keys(draftTools) as DraftTool[]
const add = compile(draftTools.add_obligation.schema)
const replace = compile(draftTools.replace_obligation.schema)
const remove = compile(draftTools.remove_obligation.schema)
const hints = compile(fileHintsSchema)
export const finalSchema = obj({})
const final = compile(finalSchema)

function allocate(used: Set<string>, prefix: string) {
  let i = 1
  while (used.has(prefix + i)) i++
  const id = prefix + i
  used.add(id)
  return id
}

export class AcceptanceDraft {
  private readonly context: AcceptancePlanContext
  private readonly used: Set<string>
  private plan: VerificationPlan
  constructor(context: AcceptancePlanContext) {
    this.context = context
    this.plan = validateDraft(
      structuredClone(
        context.draft ?? {
          version: context.scenarioVersion,
          criterionVersion: context.criterionVersion,
          criteria: context.criteria,
          obligations: [],
        }
      ),
      context
    )
    this.used = new Set(this.plan.obligations.map((o) => o.id))
  }
  snapshot() {
    return structuredClone(this.plan)
  }
  diagnosticInput(args: unknown) {
    return final.check(args) ? this.snapshot() : { invalidArguments: args }
  }
  submit(args: unknown) {
    if (!final.check(args))
      throw new Error(
        'Call submit_acceptance_plan with {}. Edit checks with the draft tools.'
      )
    const { criteria, criterionVersion, scenarioVersion } = this.context
    return validateSubmittedPlan(
      this.snapshot(),
      criteria,
      criterionVersion,
      scenarioVersion
    )
  }
  // Build a candidate first. Failed edits never mutate the draft or consume IDs.
  prepare(tool: DraftTool, args: unknown) {
    const candidate = this.snapshot()
    const checks = candidate.obligations
    let id: string | undefined
    if (tool === 'set_file_hints') {
      if (!hints.check(args))
        throw new Error(JSON.stringify(hints.errors(args)))
      candidate.fileHints = args
    } else if (tool === 'remove_obligation') {
      if (!remove.check(args))
        throw new Error(JSON.stringify(remove.errors(args)))
      id = args.id
      const index = checks.findIndex((o) => o.id === id)
      if (index < 0) throw new Error('Unknown obligation ' + id)
      checks.splice(index, 1)
    } else {
      const validator = tool === 'add_obligation' ? add : replace
      if (!validator.check(args))
        throw new Error(JSON.stringify(validator.errors(args)))
      const { target, setup, cases, procedure, evidence, ...check } = args
      let previous: VerificationPlan['obligations'][number] | undefined
      let criterionId: string
      if ('id' in check) {
        previous = checks.find((o) => o.id === check.id)
        if (!previous) throw new Error('Unknown obligation ' + check.id)
        criterionId = previous.criterionId
        id = previous.id
      } else {
        criterionId = check.criterionId
        id = allocate(new Set(this.used), criterionId + ':O')
      }
      if (check.method === 'agent_browser' && check.steps)
        throw new Error(
          'Use plain-language cases for agent_browser. Scripted steps belong to automated checks.'
        )
      const browser = check.method === 'agent_browser' && !check.viewportBounds
      if (
        !browser &&
        [target, setup, cases, procedure, evidence].some((v) => v !== undefined)
      )
        throw new Error(
          'Use target, setup, cases, procedure and evidence only for general agent_browser checks. For explicit containment use viewportBounds alone.'
        )
      const prior = previous?.specification?.cases ?? []
      const usedCases = new Set(prior.map((c) => c.id))
      const entry = {
        ...check,
        criterionId,
        id,
        ...(check.method === 'project_changes' && { changeCheck: 'scope' }),
        ...(browser && {
          specification: {
            target,
            setup,
            procedure,
            evidence,
            cases: cases?.map((input) => ({
              id:
                prior.find((c) => c.input === input)?.id ??
                allocate(usedCases, 'case-'),
              input,
            })),
          },
        }),
      }
      const unvalidated: unknown[] = checks
      unvalidated[previous ? checks.indexOf(previous) : checks.length] = entry
    }
    const plan = validateDraft(candidate, this.context)
    const details = { tool, ...(id && { id }) }
    return {
      details,
      commit: () => {
        this.plan = plan
        if (id) this.used.add(id)
      },
    }
  }
}

/** Present checks in the vocabulary used by the edit tools. */
export function draftChecks(plan: VerificationPlan) {
  return plan.obligations.map(({ specification, changeCheck, ...check }) => {
    if (changeCheck && check.method !== 'project_changes')
      throw new Error('Invalid project changes check.')
    if (!specification) return check
    return {
      ...check,
      ...specification,
      cases: specification.cases.map((c) => c.input),
    }
  })
}
