import test from 'node:test'
import assert from 'node:assert/strict'
import { BrowserReferences } from '../pi/extensions/epic/browser-references.ts'
import { probeOutput } from '../pi/extensions/epic/browser-tool-output.ts'
import type { BrowserProbe } from '../pi/extensions/epic/browser-evidence-types.ts'
import type { BrowserJudgment } from '../pi/extensions/epic/browser-measurements.ts'

function fixture(): BrowserProbe {
  return {
    id: '18a5c8bb-a1da-4662-942d-c08752b62520',
    invocationId: '4da38e2a-726b-41fd-8208-497d5001c035',
    identity: 'private',
    attempt: 1,
    criterionId: 'C',
    obligationId: 'A',
    startedAt: 100,
    completedAt: 300,
    steps: [{ action: 'observe', expression: 'private' }],
    observations: [
      {
        id: '25dcba93-ae18-4165-9523-07e893a10310',
        kind: 'observation',
        timestamp: 140,
        stepIndex: 0,
        value: 0,
      },
    ],
    images: [
      {
        id: '6f3a185a-b4ec-416f-86e2-743a139b3584',
        timestamp: 200,
        width: 10,
        height: 20,
        path: 'private',
      },
    ],
    probeErrors: ['probe issue'],
    runtimeErrors: ['runtime issue'],
    artifact: 'private',
    trace: 'private',
  }
}

function judgment(probeId: string, evidenceId: string): BrowserJudgment {
  return {
    obligationId: 'A',
    basis: 'visual',
    outcome: 'pass',
    explanation: 'Visible',
    limitations: [],
    selfCheck: {
      alternativeExplanation: 'Other target',
      counterEvidence: 'Unique marker',
      wouldPassIfBroken: false,
      reasoning: 'Marker is present',
    },
    evidenceIds: [evidenceId],
    observations: [
      {
        evidenceId,
        target: 'button',
        targetIdentity: 'marker',
        property: 'visible',
        value: 'yes',
      },
    ],
    caseResults: [
      {
        caseId: 'case-1',
        outcome: 'pass',
        evidence: [
          { probeId, evidenceId, key: 'visibility', property: 'visible' },
        ],
      },
    ],
  }
}

test('compact responses preserve coverage, image labels, observations and validation references', () => {
  const refs = new BrowserReferences()
  const probe = fixture()
  const coverage = {
    complete: false,
    cases: [{ caseId: 'case-1', missing: ['visibility'], ambiguous: [] }],
    problems: [],
  }
  const { content, details } = probeOutput(
    {
      probe,
      coverage,
      requiredKeys: ['visibility'],
      images: [
        { id: probe.images[0].id, mimeType: 'image/png', data: 'pixels' },
      ],
    },
    refs,
    'probe'
  )
  const { probeId } = details
  assert.match(probeId, /^p1-[a-f0-9]{6}$/)
  assert.deepEqual(details.coverage, coverage)
  assert.deepEqual(details.requiredKeys, ['visibility'])
  assert.deepEqual(details.runtimeErrors, probe.runtimeErrors)
  assert.deepEqual(details.probeErrors, probe.probeErrors)
  assert.equal(details.observations?.[0].value, 0)
  assert.equal(details.observations?.[0].offsetMs, 40)
  assert.equal(details.observations?.[0].id, probeId + '.m1')
  const frame = probeId + '.img1'
  assert.equal(details.images[0].id, frame)
  assert.deepEqual(content[1], {
    type: 'text',
    text: 'Image evidence ID: ' + frame,
  })
  assert.doesNotMatch(
    JSON.stringify({ details, content }),
    /private|[a-f0-9]{8}-|invocationId|startedAt|timestamp/
  )
  const input = judgment(probeId, frame)
  assert.deepEqual(
    refs.conclusion(input),
    judgment(probe.id, probe.images[0].id)
  )
  assert.equal(input.evidenceIds?.[0], frame)
  assert.equal(
    refs.feedback('Mismatch on ' + probe.id + ' ' + probe.images[0].id),
    'Mismatch on ' + probeId + ' ' + frame
  )
})

test('batch errors list available references once per kind and keep distinct issue paths', () => {
  const refs = new BrowserReferences()
  const probe = fixture()
  probe.observations = Array.from({ length: 100 }, (_, i) => ({
    ...probe.observations[0],
    id: 'sample-' + i,
  }))
  const id = refs.register(probe)
  const stale = Array.from({ length: 50 }, (_, i) => 'stale-' + i)
  const input = judgment('old-probe', stale[0])
  input.evidenceIds = stale
  const evidence = input.caseResults?.[0].evidence
  assert.ok(evidence)
  evidence.push({
    probeId: 'another-probe',
    evidenceId: stale[1],
    key: 'visibility',
    property: 'visible',
  })
  assert.throws(
    () => refs.conclusion(input),
    (error) => {
      assert.ok(error instanceof Error)
      const { issues } = JSON.parse(error.message) as {
        issues: { path: string; message: string }[]
      }
      assert.deepEqual(
        issues.map((issue) => issue.path),
        [
          ...stale.map((_, i) => `evidenceIds[${i}]`),
          'caseResults[0].evidence[0].probeId',
          'caseResults[0].evidence[1].probeId',
        ]
      )
      const lists = issues.filter((issue) =>
        issue.message.includes('Available:')
      )
      assert.equal(lists.length, 2)
      assert.ok(lists[0].message.includes(id + '.m100'))
      assert.ok(lists[1].message.endsWith('Available: ' + id + '.'))
      return true
    }
  )
})

test('references are scoped to the current obligation and invocation and require the right kind', () => {
  const refs = new BrowserReferences()
  const probe = fixture()
  const id = refs.register(probe)
  assert.equal(refs.probeId('A', id), probe.id)
  assert.throws(() => refs.probeId('B', id), /UNKNOWN_PROBE/)
  assert.throws(() => refs.probeId('A', id + '.img1'), /UNKNOWN_PROBE/)
  assert.throws(
    () => refs.conclusion(judgment(id, probe.images[0].id)),
    /INVALID_REFERENCE/
  )
  assert.throws(() => refs.conclusion(judgment(id, id)), /INVALID_REFERENCE/)
  assert.throws(
    () => refs.conclusion({ ...judgment(id, id + '.m1'), obligationId: 'B' }),
    /INVALID_REFERENCE/
  )
  assert.throws(
    () => refs.conclusion(judgment(id, id + '.img99')),
    (error) => {
      assert.ok(error instanceof Error)
      const { issues } = JSON.parse(error.message)
      assert.equal(issues.length, 1)
      assert.equal(issues[0].path, 'evidenceIds[0]')
      assert.ok(issues[0].message.includes(id + '.img1'))
      return true
    }
  )
  const next = {
    ...probe,
    invocationId: 'ad780311-b30f-4729-9267-29918bbaae52',
  }
  assert.throws(() => refs.register(next), /different invocation/)
  const fresh = new BrowserReferences()
  fresh.register(next)
  assert.throws(
    () => fresh.conclusion(judgment(id, id + '.img1')),
    /INVALID_REFERENCE/
  )
})
