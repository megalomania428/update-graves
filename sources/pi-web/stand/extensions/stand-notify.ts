interface Source {
  registerCommand: (name: string, command: {
    description: string
    handler: (args: string, ctx: { ui: { notify: (message: string, level: 'info') => void } }) =>
    Promise<void>
  }) => void
}

export default function notify (pi: Source): void {
  pi.registerCommand('stand-notify', {
    description: 'stand notification source',
    handler: async (_args, ctx) => { ctx.ui.notify('stand notice', 'info') }
  })
}
