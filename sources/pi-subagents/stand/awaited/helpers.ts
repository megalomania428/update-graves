import { COMPACT_CONTEXT, webBoot, type AgentSpec, type WebStand } from '../lib/stand.ts'

export const AWAITED_AGENTS: AgentSpec[] = [
  { name: 'web-bash', extra: ['tools: bash'] },
  { name: 'web-bad', extra: ['tools: read, no_such_tool_of_this_profile'] }
]

// The short notice of a child whose result went back to the call that waited for it.
export const SHORT = 'Its result was returned to the call that awaited it; if that result was lost, read it with check_subsession.'

// A new turn of the parent after a recorded completion would follow it within moments;
// the window of the original scenarios is kept.
export const NO_PARENT_TURN_WINDOW_MS = 2500

export async function awaitedBoot (warming = false): Promise<WebStand> {
  return await webBoot({ warming, extensions: [COMPACT_CONTEXT], agents: AWAITED_AGENTS })
}
