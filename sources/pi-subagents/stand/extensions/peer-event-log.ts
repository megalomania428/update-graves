import * as fs from 'node:fs'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

// The peer events of this session with its id, appended to the JSONL file
// STAND_PEER_LOG names, so a scenario sees which session got which event.
export default function (pi: ExtensionAPI): void {
  let sessionId: string | undefined
  pi.on('session_start', (_event, ctx) => {
    sessionId = ctx.sessionManager.getSessionId()
  })
  for (const channel of ['subagent:peer-request', 'subagent:peer-message', 'subagent:peer-reply']) {
    pi.events.on(channel, (data) => {
      const file = process.env.STAND_PEER_LOG
      if (file !== undefined && file !== '') {
        fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), sessionId, channel, data })}\n`)
      }
    })
  }
}
