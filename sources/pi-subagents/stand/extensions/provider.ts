// cspell:ignore ASKUSER CONTACTSUP FAILTURN HOLDAFTER LAUNCHHOLD NOCONTINUE NOFACT
// cspell:ignore ACCEPTREPORT cacheless ckpt
// cspell:ignore ANSWERPEER BUSYSLEEP LISTSUBS SPAWNSUB subsession subsessions
// cspell:ignore PLAINAFTER PLAINANSWER READAFTER REALCOMPACT SKIPCOMPACT STRUCTOUT
import * as fs from 'node:fs'
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type ToolCall
} from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

// The deterministic provider of the stand: only the model is scripted. Each call looks
// at the messages after the last user message and writes what it saw to the JSONL file
// PI_SUBAGENTS_WEB_AUDIT names: a `call` line first, then the full call. Holds wait for
// a file next to that audit, `<audit>.release-<id>`, and end as aborted with the turn.
// - `worker`: HOLD#<id> records a `hold` line and holds the first call of the task; a
//   checkpoint steer holds its call while `<audit>.hold-ckpt` exists (hold `ckpt`);
//   FAILTURN fails the call; STRUCTOUT calls structured_output with structured-ok;
//   CONTACTSUP and CONTACT# call contact_supervisor; BASH_SLEEP[#<id>] calls bash that
//   holds as <id>, `bash` without one; STREAM_SLOW#<id> records a `stream-start` line and
//   streams a portion of text a second until the release of <id>; PARALLEL#<k> calls k
//   bash at once that hold as `par_1` to `par_<k>`; LONG# answers with 2500 characters
//   and 31 bash calls with arguments over 200 characters; RECALL answers RECALLED <word> for a `Remember: <word>` of an earlier user
//   message, or NOFACT; CALL_READ reads fixture.txt; COMPACT# calls compact_fixture;
//   REALCOMPACT calls compact_context; anything else answers WORKER_DONE for the task,
//   with the results of its tools after it and ACCEPTANCE_REPORT when asked.
// - `parent`: while `<audit>.fork-on-notice` exists a completion notice launches a
//   waiting web-fork child; while `<audit>.yield-on-notice` exists it calls
//   yield_to_subsessions, then PARENT_WENT_ON when that did not end the run; a question with STAND_SUPERVISOR_ASK outside a launch only
//   answers PARENT_SUPERVISED; BUSYSLEEP calls bash that holds as `busy`, then answers
//   BUSY_DONE; a question card is answered with subagent_supervisor reply (a JSON answer
//   when the card asks for a structured response, STAND_DECISION_YES otherwise), then
//   PEER_ANSWERED, and ANSWERPEER answers the last card of the history so; the first call
//   for a card holds as `peer` while `<audit>.hold-peer` exists, and with
//   `<audit>.peer-seen` a card is only answered PEER_SEEN; PLAINTEXT answers PLAIN_OK;
//   STORE# answers STORED; ASKUSER asks ask_user, then ASKED; LAUNCHHOLD#<id> <json>
//   calls the subagent tool with that json and then bash that holds as <id>; LAUNCH
//   <json> calls the subagent tool with that json; CONTINUE#<id> [message] steers that
//   child; PARALLEL runs two held web-worker children in a waiting workflow; these report the
//   result of the subagent tool as PARENT_DONE. A completion notice («stopped working»,
//   «stopped before it started working») answers PARENT_NOTIFIED; LISTSUBS calls
//   list_subsessions, then PARENT_LISTED; SPAWNSUB starts a child with spawn_subsession of
//   pi-web, then PARENT_SPAWNED; anything else is answered PARENT_IDLE without a tool
//   call.

type Content = AssistantMessage['content']

// How often a hold looks for its release file.
const HOLD_POLL_MS = 50
// The pace of STREAM_SLOW#, well under the freshness of the activity a scenario checks.
const STREAM_PORTION_MS = 1000

const ACCEPTANCE_REPORT = {
  criteriaSatisfied: [{ id: 'criterion-1', status: 'satisfied', evidence: 'fixture' }],
  changedFiles: ['a.txt'],
  testsAddedOrUpdated: ['a.test.txt'],
  residualRisks: ['none'],
  diffSummary: 'fixture',
  commandsRun: [{ command: 'true', result: 'passed', summary: 'ok' }],
  validationOutput: ['ok'],
  noStagedFiles: true,
  manualNotes: 'fixture notes'
}

const PARALLEL_SCRIPT = 'const results = await runs.all([' +
  "{ key: 'a', agent: 'web-worker', task: 'HOLD#a Child A' }, " +
  "{ key: 'b', agent: 'web-worker', task: 'HOLD#b Child B' }]); " +
  'return results.map((result) => result.output);'

function textOf (message: { content: unknown }): string {
  if (typeof message.content === 'string') return message.content
  return (message.content as Array<{ text?: string }>).map((part) => part.text ?? '').join('\n')
}

function cardIdOf (text: string): string | undefined {
  return /replyTo: "([0-9a-f-]{36})"/.exec(text)?.[1]
}

async function holdUntil (file: string, signal: AbortSignal | undefined): Promise<void> {
  while (!fs.existsSync(file)) {
    if (signal?.aborted === true) throw new Error('aborted while holding')
    await new Promise((resolve) => setTimeout(resolve, HOLD_POLL_MS)) // DevSkim: ignore DS172411
  }
}

// A bash command that marks its start and runs until the stand writes its release file. It
// names the audit by the variable, so the command is the same text on every stand.
function bashHold (id: string): string {
  return `: > "$PI_SUBAGENTS_WEB_AUDIT.started-${id}"; ` +
    `while [ ! -e "$PI_SUBAGENTS_WEB_AUDIT.release-${id}" ]; do sleep 0.2; done`
}

export default function (pi: ExtensionAPI): void {
  pi.registerProvider('web-fixture', {
    baseUrl: 'http://unused.invalid', // DevSkim: ignore DS137138
    apiKey: 'fixture',
    api: 'openai-completions',
    models: ['parent', 'worker'].map((id) => ({
      id,
      name: id,
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 2048
    })),
    streamSimple (model, context, options) {
      const audit = process.env.PI_SUBAGENTS_WEB_AUDIT ?? ''
      // The providers of the warming scenarios reported no cache use, and warming decides
      // by it, so their profiles turn the cache use off.
      const cacheless = audit !== '' && fs.existsSync(`${audit}.no-cache-usage`)
      const record = (line: Record<string, unknown>): void => {
        if (audit !== '') fs.appendFileSync(audit, `${JSON.stringify(line)}\n`)
      }
      record({ model: model.id, event: 'call', at: Date.now() })
      const stream = createAssistantMessageEventStream()
      const output: AssistantMessage = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        stopReason: 'stop',
        timestamp: Date.now(),
        usage: {
          input: 10,
          output: 10,
          cacheRead: cacheless ? 0 : 7,
          cacheWrite: cacheless ? 0 : 3,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        }
      }
      const messages = context.messages
      const lastUserIndex = messages.map((message) => message.role).lastIndexOf('user')
      const lastUser = lastUserIndex === -1 ? '' : textOf(messages[lastUserIndex])
      const results = messages.slice(lastUserIndex + 1).filter((message) => message.role === 'toolResult')
      const resultsOf = (name: string): typeof results => results.filter((message) =>
        'toolName' in message && message.toolName === name)
      const hasTool = (name: string): boolean => (context.tools ?? []).some((tool) => tool.name === name)
      const call = (name: string, args: ToolCall['arguments']): Content[number] =>
        ({ type: 'toolCall', id: `${name}_${results.length}`, name, arguments: args })
      const text = (value: string): Content[number] => ({ type: 'text', text: value })
      const bashCalls = (prefix: string, commands: string[]): Content => commands.map((command, index) =>
        ({ type: 'toolCall', id: `${prefix}_${index + 1}`, name: 'bash', arguments: { command } }))
      const first = results.length === 0
      const flag = (name: string): boolean => audit !== '' && fs.existsSync(`${audit}.${name}`)
      // A reply that goes on until its release, with one `start` like any streamed reply.
      const streamSlow = async (id: string): Promise<void> => {
        const part = { type: 'text' as const, text: '' }
        output.content = [part]
        record({ model: model.id, event: 'stream-start', stream: id, at: Date.now() })
        stream.push({ type: 'start', partial: output })
        stream.push({ type: 'text_start', contentIndex: 0, partial: output })
        const emit = (delta: string): void => {
          part.text += delta
          stream.push({ type: 'text_delta', contentIndex: 0, delta, partial: output })
        }
        for (let portion = 1; !flag(`release-${id}`); portion += 1) {
          await new Promise((resolve) => setTimeout(resolve, STREAM_PORTION_MS)) // DevSkim: ignore DS172411
          if (options?.signal?.aborted === true) throw new Error('aborted while streaming')
          emit(`portion ${portion} `)
        }
        emit('streamed')
        stream.push({ type: 'text_end', contentIndex: 0, content: part.text, partial: output })
      }
      const worker = async (): Promise<Content> => {
        const hold = /HOLD#(\w+)/.exec(lastUser)?.[1]
        if (hold !== undefined && first && audit !== '') {
          record({ model: model.id, event: 'hold', hold, systemPrompt: context.systemPrompt })
          await holdUntil(`${audit}.release-${hold}`, options?.signal)
        }
        // A checkpoint steer holds the next call of its child when the stand asks for it,
        // so the run timeout ends that same child.
        if (lastUser.includes('Deadline checkpoint from the runner') && first && audit !== '' &&
          fs.existsSync(`${audit}.hold-ckpt`)) {
          record({
            model: model.id,
            event: 'hold',
            hold: 'ckpt',
            lastUser: lastUser.slice(0, 300),
            systemPrompt: context.systemPrompt
          })
          await holdUntil(`${audit}.release-ckpt`, options?.signal)
        }
        if (lastUser.includes('FAILTURN') && first) throw new Error('stand fixture failure')
        if (lastUser.includes('STRUCTOUT') && first && hasTool('structured_output')) {
          return [call('structured_output', { value: { answer: 'structured-ok' } })]
        }
        if (lastUser.includes('CONTACTSUP') && first && hasTool('contact_supervisor')) {
          return [call('contact_supervisor', {
            reason: 'need_decision',
            message: 'Which option should the child take?'
          })]
        }
        if (lastUser.includes('CONTACT#') && first && hasTool('contact_supervisor')) {
          return [call('contact_supervisor', {
            reason: 'need_decision',
            message: 'Which way should the task go? STAND_SUPERVISOR_ASK'
          })]
        }
        const slowBash = /BASH_SLEEP(?:#(\w+))?/.exec(lastUser)
        if (slowBash !== null && first) return [call('bash', { command: bashHold(slowBash[1] ?? 'bash') })]
        const batch = /PARALLEL#(\d+)/.exec(lastUser)?.[1]
        if (batch !== undefined) {
          return first
            ? bashCalls('par', Array.from({ length: Number(batch) }, (_, index) => bashHold(`par_${index + 1}`)))
            : [text('parallel done')]
        }
        if (lastUser.includes('LONG#')) {
          return first
            ? [text('x'.repeat(2500)), ...bashCalls('long',
                Array.from({ length: 31 }, (_, index) => `true # ${'y'.repeat(250)} ${index + 1}`))]
            : [text('long done')]
        }
        if (lastUser.includes('RECALL')) {
          // The fact the parent stored before the launch; a child without the history of
          // the parent has none.
          const fact = messages.slice(0, lastUserIndex).filter((message) => message.role === 'user')
            .map(textOf).map((value) => /Remember: (\w+)/.exec(value)?.[1]).find(Boolean)
          return [text(fact === undefined ? 'NOFACT' : `RECALLED ${fact}`)]
        }
        if (lastUser.includes('CALL_READ') && first) return [call('read', { path: 'fixture.txt' })]
        if (lastUser.includes('COMPACT#') && first && hasTool('compact_fixture')) {
          return [call('compact_fixture', {
            plainAfter: lastUser.includes('PLAINAFTER'),
            skip: lastUser.includes('SKIPCOMPACT'),
            noContinuation: lastUser.includes('NOCONTINUE'),
            readAfter: lastUser.includes('READAFTER'),
            holdAfter: /HOLDAFTER#(\w+)/.exec(lastUser)?.[1]
          })]
        }
        // The tool check keeps the summary request of a compaction, whose last user
        // message quotes the conversation, from calling the tool.
        if (lastUser.includes('REALCOMPACT') && first && hasTool('compact_context')) {
          return [call('compact_context', {
            instructions: 'keep the facts',
            next: 'answer with the continuation marker'
          })]
        }
        const after = first ? '' : ` after ${results.map(textOf).join(' | ')}`
        const report = lastUser.includes('ACCEPTREPORT') ||
          (lastUser.includes('Compaction continuation') && !lastUser.includes('PLAINANSWER'))
        return [text(`WORKER_DONE for ${lastUser.slice(0, 4000)}${after}` +
          (report ? `\nACCEPTANCE_REPORT: ${JSON.stringify(ACCEPTANCE_REPORT)}` : ''))]
      }
      const parent = async (): Promise<Content> => {
        const delegated = resultsOf('subagent')
        const done = (): Content => [text(`PARENT_DONE: ${textOf(delegated[0]).slice(0, 2000)}`)]
        const launched = /LAUNCH (\{.*\})/s.exec(lastUser)?.[1]
        const held = /LAUNCHHOLD#(\w+) (\{.*\})/s.exec(lastUser)
        const continued = /CONTINUE#(\S+)(?: (.*))?/s.exec(lastUser)
        const notice = lastUser.includes('stopped working') ||
          lastUser.includes('stopped before it started working')
        const card = lastUser.includes('ANSWERPEER')
          ? messages.map(textOf).filter((value) => cardIdOf(value) !== undefined).at(-1) ?? ''
          : lastUser
        const cardId = cardIdOf(card)
        if (notice && audit !== '' && fs.existsSync(`${audit}.fork-on-notice`)) {
          return delegated.length === 0
            ? [call('subagent', { async: false, agent: 'web-fork', task: 'RECALL on notice' })]
            : done()
        }
        if (notice && flag('yield-on-notice')) {
          return first ? [call('yield_to_subsessions', {})] : [text('PARENT_WENT_ON')]
        }
        if (launched === undefined && held === null && lastUser.includes('STAND_SUPERVISOR_ASK')) {
          return [text('PARENT_SUPERVISED')]
        }
        if (lastUser.includes('BUSYSLEEP')) {
          return first ? [call('bash', { command: bashHold('busy') })] : [text('BUSY_DONE')]
        }
        if (cardId !== undefined && flag('peer-seen')) return [text('PEER_SEEN')]
        if (cardId !== undefined) {
          if (first && flag('hold-peer')) {
            record({ model: model.id, event: 'hold', hold: 'peer' })
            await holdUntil(`${audit}.release-peer`, options?.signal)
          }
          const structured = card.includes('Structured response requested')
          return first
            ? [call('subagent_supervisor', {
                action: 'reply',
                replyTo: cardId,
                message: structured
                  ? '```json\n{"answers":{"q1":"stand-answer"}}\n```'
                  : 'STAND_DECISION_YES'
              })]
            : [text('PEER_ANSWERED')]
        }
        if (lastUser.includes('PLAINTEXT')) return [text('PLAIN_OK')]
        if (lastUser.startsWith('STORE#')) return [text('STORED')]
        if (lastUser.includes('ASKUSER')) {
          return first
            ? [call('ask_user', { questions: [{ id: 'q1', question: 'Which way should the task go?' }] })]
            : [text('ASKED')]
        }
        if (held !== null) {
          if (delegated.length === 0) return [call('subagent', JSON.parse(held[2]))]
          if (resultsOf('bash').length === 0) return [call('bash', { command: bashHold(held[1]) })]
          return done()
        }
        if (launched !== undefined) {
          return delegated.length === 0 ? [call('subagent', JSON.parse(launched))] : done()
        }
        if (notice) return [text(`PARENT_NOTIFIED: ${lastUser.slice(0, 4000)}`)]
        if (lastUser.includes('LISTSUBS')) {
          return first
            ? [call('list_subsessions', {})]
            : [text(`PARENT_LISTED: ${textOf(results[0]).slice(0, 3000)}`)]
        }
        if (lastUser.includes('SPAWNSUB')) {
          return first
            ? [call('spawn_subsession', { prompt: 'Do the spawn task', model: 'web-fixture/worker' })]
            : [text(`PARENT_SPAWNED: ${textOf(results[0]).slice(0, 500)}`)]
        }
        if (continued !== null) {
          return delegated.length === 0
            ? [call('subagent', {
                action: 'steer',
                id: continued[1],
                message: continued[2] ?? 'CONTINUED turn'
              })]
            : done()
        }
        if (lastUser.includes('PARALLEL')) {
          return delegated.length === 0 ? [call('subagent', { workflowScript: PARALLEL_SCRIPT, async: false })] : done()
        }
        return [text(`PARENT_IDLE: ${lastUser.slice(0, 4000)}`)]
      }
      const run = async (): Promise<void> => {
        try {
          const slow = model.id === 'worker' && first ? /STREAM_SLOW#(\w+)/.exec(lastUser)?.[1] : undefined
          if (slow !== undefined) await streamSlow(slow)
          else output.content = model.id === 'worker' ? await worker() : await parent()
          output.stopReason = output.content.some((part) => part.type === 'toolCall') ? 'toolUse' : 'stop'
          record({
            model: model.id,
            lastUser,
            users: messages.filter((message) => message.role === 'user').map(textOf),
            messages,
            systemPrompt: context.systemPrompt,
            tools: (context.tools ?? []).map((tool) => tool.name).sort(),
            content: output.content,
            at: Date.now()
          })
          if (slow === undefined) stream.push({ type: 'start', partial: output })
          stream.push({ type: 'done', reason: output.stopReason, message: output })
        } catch (error) {
          const reason = options?.signal?.aborted === true ? 'aborted' : 'error'
          output.stopReason = reason
          output.errorMessage = error instanceof Error ? error.message : String(error)
          stream.push({ type: 'error', reason, error: output })
        }
        stream.end()
      }
      // The caller subscribes after it gets the stream, as with a network provider.
      queueMicrotask(() => { void run() })
      return stream
    }
  })
}
