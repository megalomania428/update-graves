// cspell:ignore chatcmpl
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as http from 'node:http'
import type * as net from 'node:net'
import * as path from 'node:path'
import {
  COMPACT_CONTEXT, waitFor, webBoot, type AgentSpec, type Entry, type ProfileOptions, type WebStand
} from '../lib/stand.ts'
import { parentAnswers } from '../lib/runs.ts'

export const FORK_AGENTS: AgentSpec[] = [
  { name: 'web-fork', extra: ['tools: read', 'defaultContext: fork'] },
  { name: 'web-bash', extra: ['tools: bash'] },
  { name: 'web-bad', extra: ['tools: read, no_such_tool_of_this_profile'] }
]

export const FACT = 'STORE# Remember: PINEAPPLE'

export async function forkBoot (options: ProfileOptions = {}): Promise<WebStand> {
  return await webBoot({ extensions: [COMPACT_CONTEXT], agents: FORK_AGENTS, ...options })
}

// The parent stores a text without a tool call, so a fork has its history.
export async function store (s: WebStand, text: string): Promise<void> {
  const before = parentAnswers(s, 'STORED').length
  await s.send(text)
  await waitFor('the parent to store the text', () => parentAnswers(s, 'STORED').length > before, 60_000)
}

// pi-subagents writes the file of a child next to the file of its parent.
function sessionsDirOf (s: WebStand): string {
  return path.dirname(s.parentFile)
}

export function childFileOf (s: WebStand, id: string): string {
  const name = fs.readdirSync(sessionsDirOf(s)).find((file) => file.endsWith(`_${id}.jsonl`))
  assert.ok(name !== undefined, `the file of the child ${id}`)
  return path.join(sessionsDirOf(s), name)
}

export function policyIndex (entries: Entry[]): number {
  return entries.findIndex((entry) => entry.type === 'custom' &&
    String(entry.customType).includes('pi-subagents') &&
    String(entry.customType).includes('policy'))
}

export function rememberIndex (entries: Entry[]): number {
  return entries.findIndex((entry) => entry.type === 'message' &&
    JSON.stringify(entry.message).includes('Remember: PINEAPPLE'))
}

export function noForks (s: WebStand, what: string): void {
  const forks = path.join(sessionsDirOf(s), path.basename(s.parentFile, '.jsonl'), 'forks')
  assert.ok(!fs.existsSync(forks), `${what}: no forks directory is left`)
}

export function recoveryFiles (s: WebStand): string[] {
  return fs.readdirSync(sessionsDirOf(s)).filter((name) => name.endsWith('.pruned-recovery.json'))
}

export function sessionFiles (s: WebStand): string[] {
  return fs.readdirSync(sessionsDirOf(s)).filter((name) => name.endsWith('.jsonl'))
}

export const PRUNED_CONFIG = { forkContext: { mode: 'pruned', model: 'web-summary/summary' } }

export interface SummaryServer {
  port: number
  // The audit of the stand the summary calls go to; `<audit>.summary-bad` makes the
  // model answer text that is not JSON.
  attach: (audit: string) => void
  // Keep-alive connections of Pi would hold a plain close, so they end with it.
  close: () => void
}

// The pruning model of a fork is called straight through the OpenAI-compatible API,
// not through the provider of the stand.
export async function startSummaryServer (): Promise<SummaryServer> {
  let audit = ''
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const content = body.messages.filter((message: Entry) => message.role === 'user').at(-1)?.content
      const user = typeof content === 'string'
        ? content
        : (content ?? []).map((part: Entry) => part.text ?? '').join('\n')
      const bad = audit !== '' && fs.existsSync(`${audit}.summary-bad`)
      const text = bad
        ? 'not json'
        : JSON.stringify({
          summaries: JSON.parse(user).items.map((item: Entry) =>
            ({ itemId: item.itemId, summary: `Summary of ${String(item.itemId)}.` }))
        })
      if (audit !== '') {
        fs.appendFileSync(audit, `${JSON.stringify({
          model: 'summary', lastUser: user.slice(0, 200), content: text.slice(0, 200)
        })}\n`)
      }
      const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
      const base = { id: 'chatcmpl-stand', object: 'chat.completion.chunk', created: 1, model: 'summary' }
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({
          ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }]
        })}\n\n`)
        res.write(`data: ${JSON.stringify({
          ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage
        })}\n\n`)
        res.end('data: [DONE]\n\n')
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage
        }))
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve()) // DevSkim: ignore DS162092
  })
  return {
    port: (server.address() as net.AddressInfo).port,
    attach: (file) => { audit = file },
    close: () => {
      server.close()
      server.closeAllConnections()
    }
  }
}

// models.json providers of the summary model on that server.
export function summaryModels (port: number): Entry {
  return {
    'web-summary': {
      baseUrl: `http://127.0.0.1:${port}/v1`, // DevSkim: ignore DS162092,DS137138
      apiKey: 'fixture',
      api: 'openai-completions',
      models: [{
        id: 'summary',
        name: 'summary',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 2048
      }]
    }
  }
}
