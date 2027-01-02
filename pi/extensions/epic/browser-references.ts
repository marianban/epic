import type { BrowserProbe } from './browser-evidence-types.ts'
import type { BrowserJudgment } from './browser-measurements.ts'
import type { BrowserValidationIssue } from './browser-validation.ts'

interface Entry {
  id: string
  obligationId: string
  probe: boolean
}

/** One table per verifier subprocess. Only opaque IDs and their ownership are retained. */
export class BrowserReferences {
  private readonly entries = new Map<string, Entry>()
  private readonly aliases = new Map<string, string>()
  private invocationId?: string
  private count = 0

  register(probe: BrowserProbe) {
    if (
      this.invocationId !== undefined &&
      this.invocationId !== probe.invocationId
    )
      throw new Error('Browser response belongs to a different invocation.')
    this.invocationId = probe.invocationId
    const name =
      this.aliases.get(probe.id) ??
      `p${++this.count}-${probe.invocationId.slice(0, 6)}`
    const add = (id: string, ref: string) => {
      const previous = this.entries.get(ref)
      if (
        (previous &&
          (previous.id !== id ||
            previous.obligationId !== probe.obligationId)) ||
        (this.aliases.has(id) && this.aliases.get(id) !== ref)
      )
        throw new Error('Browser evidence reference changed.')
      this.entries.set(ref, {
        id,
        obligationId: probe.obligationId,
        probe: id === probe.id,
      })
      this.aliases.set(id, ref)
    }
    add(probe.id, name)
    probe.observations.forEach((o, i) => add(o.id, `${name}.m${i + 1}`))
    probe.images.forEach((img, i) => add(img.id, `${name}.img${i + 1}`))
    return name
  }

  alias(id: string) {
    const ref = this.aliases.get(id)
    if (!ref)
      throw new Error('Browser response includes unregistered evidence.')
    return ref
  }

  feedback(message: string) {
    return message.replace(
      /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi,
      (id) => this.aliases.get(id) ?? id
    )
  }

  private resolve(
    obligationId: string,
    ref: string,
    probe: boolean,
    path: string,
    issues: Map<string, BrowserValidationIssue>
  ) {
    const entry = this.entries.get(ref)
    if (entry && entry.obligationId === obligationId && entry.probe === probe)
      return entry.id
    const code = probe ? 'UNKNOWN_PROBE' : 'INVALID_REFERENCE'
    const key = code + '/' + ref
    if (!issues.has(key)) {
      issues.set(key, {
        code,
        path,
        message: `Unknown reference ${ref} for this obligation and invocation.`,
      })
    }
    return ref
  }

  private check(
    obligationId: string,
    issues: Map<string, BrowserValidationIssue>
  ) {
    if (!issues.size) return
    const listed = new Set<string>()
    for (const issue of issues.values()) {
      if (listed.has(issue.code)) continue
      listed.add(issue.code)
      const probe = issue.code === 'UNKNOWN_PROBE'
      const available = [...this.entries]
        .filter(([, v]) => v.obligationId === obligationId && v.probe === probe)
        .map(([name]) => name)
      issue.message += ` Available: ${available.join(', ') || 'none'}.`
    }
    throw new Error(
      JSON.stringify({ accepted: false, issues: [...issues.values()] })
    )
  }

  probeId(obligationId: string, ref: string) {
    const issues = new Map<string, BrowserValidationIssue>()
    const id = this.resolve(obligationId, ref, true, 'probeId', issues)
    this.check(obligationId, issues)
    return id
  }

  conclusion(input: BrowserJudgment) {
    const issues = new Map<string, BrowserValidationIssue>()
    const resolve = (ref: string, path: string, probe = false) =>
      this.resolve(input.obligationId, ref, probe, path, issues)
    const result = structuredClone(input)
    result.evidenceIds = result.evidenceIds?.map((ref, i) =>
      resolve(ref, `evidenceIds[${i}]`)
    )
    result.observations?.forEach((o, i) => {
      o.evidenceId = resolve(o.evidenceId, `observations[${i}].evidenceId`)
    })
    result.caseResults?.forEach((item, i) =>
      item.evidence?.forEach((e, j) => {
        const path = `caseResults[${i}].evidence[${j}]`
        e.probeId = resolve(e.probeId, path + '.probeId', true)
        e.evidenceId = resolve(e.evidenceId, path + '.evidenceId')
      })
    )
    this.check(input.obligationId, issues)
    return result
  }
}
