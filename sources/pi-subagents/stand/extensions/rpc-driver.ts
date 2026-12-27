import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

// The stand drives the event-bus RPC of pi-subagents without a model turn: `/rpc
// <method> <json params>` sends one request and appends the reply to the JSONL file
// STAND_RPC_LOG names, with the session start and the events of the session the
// scenarios wait for.

// A limit, not a wait: a request that pi-subagents never answers fails after it.
const RPC_REPLY_LIMIT_MS = 60_000

export default function (pi: ExtensionAPI): void {
  const log = (record: Record<string, unknown>): void => {
    const file = process.env.STAND_RPC_LOG
    if (file !== undefined && file !== '') {
      fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), ...record })}\n`)
    }
  }
  pi.on('session_start', (_event, ctx) => log({
    event: 'session_start',
    sessionId: ctx.sessionManager.getSessionId(),
    sessionFile: ctx.sessionManager.getSessionFile()
  }))
  pi.events.on('subagent:async-complete', (data) => log({ event: 'subagent:async-complete', data }))
  pi.events.on('subagent:supervisor-request', (data) => log({ event: 'subagent:supervisor-request', data }))
  pi.registerCommand('rpc', {
    description: 'Stand: one pi-subagents RPC request without a model turn.',
    handler: async (args, ctx) => {
      const text = String(args ?? '').trim()
      const space = text.indexOf(' ')
      const method = space < 0 ? text : text.slice(0, space)
      const params: unknown = space < 0 ? undefined : JSON.parse(text.slice(space + 1))
      const requestId = randomUUID()
      const reply = await new Promise<unknown>((resolve) => {
        const timer = setTimeout(() => resolve({ // DevSkim: ignore DS172411
          success: false,
          error: { code: 'stand_timeout', message: 'no reply in 60 s' }
        }), RPC_REPLY_LIMIT_MS) // DevSkim: ignore DS172411
        const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (value) => {
          clearTimeout(timer)
          off?.()
          resolve(value)
        })
        pi.events.emit('subagents:rpc:v1:request', {
          version: 1,
          requestId,
          method,
          ...(params === undefined ? {} : { params })
        })
      })
      log({ sessionId: ctx.sessionManager.getSessionId(), method, params, reply })
    }
  })
  // A terminal Pi in RPC mode has no built-in /reload.
  pi.registerCommand('stand-reload', {
    description: 'Stand: reload this session like /reload.',
    handler: async (_args, ctx) => {
      log({ reload: true, sessionId: ctx.sessionManager.getSessionId() })
      await ctx.reload()
    }
  })
}
