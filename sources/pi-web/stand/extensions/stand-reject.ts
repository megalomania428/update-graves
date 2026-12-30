// cspell:ignore HOOKREJECT
import { existsSync, watch, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface Source {
  on: (name: 'input', callback: (event: { text?: string }) => Promise<{
    action: 'handled' | 'continue'
  }>) => void
}

async function waitForRelease (file: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const check = (): void => {
      if (existsSync(file)) return
      watcher.close()
      resolve()
    }
    const watcher = watch(dirname(file), check)
    watcher.on('error', (error) => {
      watcher.close()
      reject(error)
    })
    check()
  })
}

export default function rejectInput (pi: Source): void {
  pi.on('input', async (event) => {
    if (event.text?.includes('HOOKREJECT') !== true) return { action: 'continue' }
    const root = process.env.STAND_INPUT_ROOT
    if (root === undefined) throw new Error('missing input hold directory')
    const hold = join(root, 'input.hold')
    writeFileSync(join(root, 'input.started'), '')
    await waitForRelease(hold)
    return { action: 'handled' }
  })
}
