import * as fs from 'node:fs'
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type ToolCall
} from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

// The deterministic provider of the stand: only the model is scripted. Each call looks
// at the messages after the last user message and writes what it saw to the JSONL file
// PI_SUBAGENTS_WEB_AUDIT names: a `call` line first, then the full call.
// - `worker` answers WORKER_DONE for the task.
// - `parent` answers a peer question card with subagent_supervisor reply (a JSON answer
//   when the card asks for a structured response, STAND_DECISION_YES otherwise), then
//   PEER_ANSWERED; PLAINTEXT answers PLAIN_OK; STORE# answers STORED; LAUNCH <json>
//   calls the subagent tool with that json and reports its result as PARENT_DONE; a
//   completion notice («stopped working») answers PARENT_NOTIFIED; anything else is
//   answered PARENT_IDLE without a tool call.

type Content = AssistantMessage['content']

function textOf (message: { content: unknown }): string {
  if (typeof message.content === 'string') return message.content
  return (message.content as Array<{ text?: string }>).map((part) => part.text ?? '').join('\n')
}

function cardIdOf (text: string): string | undefined {
  return /replyTo: "([0-9a-f-]{36})"/.exec(text)?.[1]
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
    streamSimple (model, context) {
      const audit = process.env.PI_SUBAGENTS_WEB_AUDIT
      const record = (line: Record<string, unknown>): void => {
        if (audit !== undefined && audit !== '') fs.appendFileSync(audit, `${JSON.stringify(line)}\n`)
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
          cacheRead: 7,
          cacheWrite: 3,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        }
      }
      const messages = context.messages
      const lastUserIndex = messages.map((message) => message.role).lastIndexOf('user')
      const lastUser = lastUserIndex === -1 ? '' : textOf(messages[lastUserIndex])
      const results = messages.slice(lastUserIndex + 1).filter((message) => message.role === 'toolResult')
      const call = (name: string, args: ToolCall['arguments']): Content[number] =>
        ({ type: 'toolCall', id: `${name}_${results.length}`, name, arguments: args })
      const text = (value: string): Content[number] => ({ type: 'text', text: value })
      if (model.id === 'worker') {
        output.content = [text(`WORKER_DONE for ${lastUser.slice(0, 4000)}`)]
      } else {
        const delegated = results.filter((message) => 'toolName' in message &&
          message.toolName === 'subagent')
        const launched = /LAUNCH (\{.*\})/s.exec(lastUser)?.[1]
        const cardId = cardIdOf(lastUser)
        const structured = cardId !== undefined && lastUser.includes('Structured response requested')
        if (cardId !== undefined) {
          output.content = results.length === 0
            ? [call('subagent_supervisor', {
                action: 'reply',
                replyTo: cardId,
                message: structured
                  ? '```json\n{"answers":{"q1":"stand-answer"}}\n```'
                  : 'STAND_DECISION_YES'
              })]
            : [text('PEER_ANSWERED')]
        } else if (lastUser.includes('PLAINTEXT')) {
          output.content = [text('PLAIN_OK')]
        } else if (lastUser.startsWith('STORE#')) {
          output.content = [text('STORED')]
        } else if (launched !== undefined) {
          output.content = delegated.length === 0
            ? [call('subagent', JSON.parse(launched))]
            : [text(`PARENT_DONE: ${textOf(delegated[0]).slice(0, 2000)}`)]
        } else if (lastUser.includes('stopped working')) {
          output.content = [text(`PARENT_NOTIFIED: ${lastUser.slice(0, 4000)}`)]
        } else {
          output.content = [text(`PARENT_IDLE: ${lastUser.slice(0, 4000)}`)]
        }
      }
      output.stopReason = output.content.some((part) => part.type === 'toolCall') ? 'toolUse' : 'stop'
      record({
        model: model.id,
        lastUser,
        users: messages.filter((message) => message.role === 'user').map(textOf),
        systemPrompt: context.systemPrompt,
        tools: (context.tools ?? []).map((tool) => tool.name).sort(),
        content: output.content,
        at: Date.now()
      })
      // The caller subscribes after it gets the stream, as with a network provider.
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: output })
        stream.push({ type: 'done', reason: output.stopReason, message: output })
        stream.end()
      })
      return stream
    }
  })
}
