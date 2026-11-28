export const EPIC_COMMANDS = {
  start: 'epic',
  status: 'epic-status',
  resume: 'epic-resume',
} as const

export type EpicCommandName = (typeof EPIC_COMMANDS)[keyof typeof EPIC_COMMANDS]

export function slashCommand(command: EpicCommandName): `/${EpicCommandName}` {
  return `/${command}`
}
