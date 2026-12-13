import { appendFileSync } from 'node:fs'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

const LOG = '/var/tmp/cache-warming-decisions.log'

export default function (pi: ExtensionAPI): void {
  pi.on('cache_warming_decision', (event, ctx) => {
    const line = [new Date().toISOString(), ctx.sessionManager.getSessionId(), event.action,
      event.warmCost.toFixed(4), event.missCost.toFixed(4), event.continuationProbability]
    appendFileSync(LOG, `${line.join(' ')}\n`)
    return undefined
  })
}
