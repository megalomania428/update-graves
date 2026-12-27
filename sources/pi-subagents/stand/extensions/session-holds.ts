import * as fs from 'node:fs'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

// Holds of the stand on session events, each switched on by a file next to the audit
// and recorded there as a `hold` line, until `<audit>.release-<hold>` appears:
// - `<audit>.hold-start` holds the opening of the session of a pi-subagents child (its
//   file header carries piSubagentsChild), so the stand can act before the child
//   accepted its task (hold `start`);
// - `<audit>.hold-compact` holds a compaction before it starts, so the stand decides
//   when a slow compaction ends (hold `compact`).
// Without these files the extension does nothing, so every profile loads it.

// How often a hold looks for its release file.
const HOLD_POLL_MS = 50

async function hold (audit: string, model: string, name: string): Promise<void> {
  fs.appendFileSync(audit, `${JSON.stringify({ model, event: 'hold', hold: name })}\n`)
  while (!fs.existsSync(`${audit}.release-${name}`)) {
    await new Promise((resolve) => setTimeout(resolve, HOLD_POLL_MS)) // DevSkim: ignore DS172411
  }
}

export default function (pi: ExtensionAPI): void {
  const audit = (): string => process.env.PI_SUBAGENTS_WEB_AUDIT ?? ''
  pi.on('session_start', async (_event, ctx) => {
    const header = ctx.sessionManager.getHeader?.() as { piSubagentsChild?: boolean } | null | undefined
    if (audit() === '' || header?.piSubagentsChild !== true || !fs.existsSync(`${audit()}.hold-start`)) return
    await hold(audit(), 'child-open', 'start')
  })
  pi.on('session_before_compact', async () => {
    if (audit() === '' || !fs.existsSync(`${audit()}.hold-compact`)) return
    await hold(audit(), 'compaction', 'compact')
  })
}
