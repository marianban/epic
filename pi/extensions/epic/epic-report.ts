import { loadEpicEvents, writeEpicReport } from './persistence.ts'
import { browserToolReport } from './browser-tool-report.ts'
import { submissionReport } from './submission-report.ts'
import type { EpicRunIdentity } from './types.ts'

export async function refreshEpicReport(state: EpicRunIdentity) {
  const events = await loadEpicEvents(state)
  const summary = [submissionReport(events), browserToolReport(events)]
    .filter(Boolean)
    .join('\n')
  const final = [...events]
    .reverse()
    .find(
      (event) =>
        event.type === 'checks_completed' && event.payload.suite === 'final'
    )
  await writeEpicReport(
    state,
    [
      '# Epic ' + state.epicId,
      '',
      final
        ? 'Latest final checks ' +
          (final.payload.passed ? 'passed.' : 'failed.')
        : 'Final checks pending.',
      '',
      summary,
    ].join('\n')
  )
  return summary
}
