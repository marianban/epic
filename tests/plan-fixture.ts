import type { ImplementationPlan } from '../pi/extensions/epic/plan-submission.ts'
export const draftPlan: ImplementationPlan = {
  objective: 'Add metadata',
  scope: { read: [], modify: [], create: ['package.json'], delete: [] },
  repositoryFindings: [],
  proposedDesign: ['Use package.json'],
  implementationSteps: ['Add package.json'],
  acceptanceCriteria: ['Package metadata exists.'],
  verification: ['test -f package.json'],
  risks: [],
  openQuestions: [],
  revisionLog: ['Initial draft'],
}
