import type { ImplementationPlan } from './plan-submission.ts'

function bullets(items: string[]) {
  return items.length
    ? items.map((item) => '- ' + item.replaceAll('\n', '\n  ')).join('\n')
    : '- None'
}

function renderCommand(command: string) {
  if (!command.includes('\n')) {
    return command.includes('`') ? command : '`' + command + '`'
  }
  let fence = '```'
  while (command.includes(fence)) fence += '`'
  return fence + 'sh\n' + command + '\n' + fence
}

export function renderPlan(plan: ImplementationPlan): string {
  const sections = [
    '# Implementation Plan',
    '## Status',
    'Draft — awaiting human approval.',
    '## Objective',
    plan.objective,
    '## Scope',
    '### Read',
    bullets(plan.scope.read),
    '### Modify',
    bullets(plan.scope.modify),
    '### Create',
    bullets(plan.scope.create),
    '### Delete',
    bullets(plan.scope.delete),
    '## Repository Findings',
    bullets(plan.repositoryFindings),
    '## Proposed Design',
    bullets(plan.proposedDesign),
    '## Implementation Steps',
    plan.implementationSteps
      .map((step, i) => {
        const prefix = i + 1 + '. '
        return prefix + step.replaceAll('\n', '\n' + ' '.repeat(prefix.length))
      })
      .join('\n'),
    '## Acceptance Criteria',
    bullets(plan.acceptanceCriteria),
    '## Verification',
    bullets(plan.verification.map(renderCommand)),
    '## Risks and Edge Cases',
    bullets(plan.risks),
    '## Open Questions',
    bullets(plan.openQuestions),
    '## Revision Log',
    bullets(plan.revisionLog),
    '## Human Review Instructions',
    'Edit this file directly or add instructions prefixed with `R:`. Save and select **Continue** to request revisions. Select **Continue** with no remaining instructions to approve.',
  ]
  return sections.join('\n\n')
}
