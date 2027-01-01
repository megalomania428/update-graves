const WORK_ENTRY = 'pi-web.background-work'
const WORK_ID = 'stand-work'

interface Source {
  registerCommand: (name: string, command: {
    description: string
    handler: (args: string) => Promise<void>
  }) => void
  appendEntry: (customType: string, data: Record<string, unknown>) => void
  sendMessage: (message: { customType: string, content: string, display: boolean },
    options: { triggerTurn: boolean, deliverAs: 'followUp' }) => void
}

export default function background (pi: Source): void {
  pi.registerCommand('stand-work-start', {
    description: 'registers the background work of the stand with a label',
    handler: async (label) => {
      pi.appendEntry(WORK_ENTRY, { version: 1, id: WORK_ID, state: 'started', label })
    }
  })
  pi.registerCommand('stand-work-finish', {
    description: 'wakes the session and finishes the background work of the stand',
    handler: async (text) => {
      // The message goes first: a parent that yields between the two still wakes.
      pi.sendMessage({ customType: 'stand-work', content: text, display: true },
        { triggerTurn: true, deliverAs: 'followUp' })
      pi.appendEntry(WORK_ENTRY, { version: 1, id: WORK_ID, state: 'finished' })
    }
  })
}
