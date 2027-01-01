// The tool calls of a parent, its completion notices and the commands of its extension.
// cspell:ignore subsession
import {
  CHILD_PROMPT, checkReply, logFailure, sessionRoute, waitFor,
  type Entry, type Session, type Stand
} from '../lib/stand.ts'

export interface ToolCall {
  text: string
  details: Entry
  // The model got the result: the call did not end the run.
  continued: boolean
}

export async function guard (s: Stand, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    logFailure(s)
    throw error
  } finally {
    await s.stop()
  }
}

export async function runCommand (s: Stand, session: Session, text: string): Promise<void> {
  checkReply(await s.api('POST', sessionRoute(session, '/commands/run'), {
    cwd: session.cwd, text
  }), text)
}

// One prompt that makes the model call the tool, done when the run of it ended.
export async function callTool (s: Stand, session: Session, tool: string): Promise<ToolCall> {
  const results = (): Entry[] => s.entries(session).filter((entry) => entry.type === 'message' &&
    entry.message?.role === 'toolResult' && entry.message.toolName === tool)
  const before = results().length
  const asked = s.stub.journal.length
  await s.send(session, `CALL ${tool}`)
  const result = await waitFor(`the end of the run that called ${tool}`, async () => {
    const found = results()[before]
    if (found === undefined) return undefined
    return (await s.status(session)).isStreaming === false ? found : undefined
  })
  return {
    text: result.message.content.map((part: Entry) => part.text ?? '').join(''),
    details: result.message.details,
    continued: s.stub.journal.slice(asked).some((entry) =>
      entry.kind === 'plain' && entry.toolResult === true)
  }
}

// Starts a child whose only answer the stub holds until releaseReply.
export async function spawnHeldChild (s: Stand, session: Session): Promise<string> {
  s.stub.holdReplyTo = CHILD_PROMPT
  const spawned = await callTool(s, session, 'spawn_subsession')
  await waitFor('the held answer of the child', () => s.stub.releaseReply !== undefined)
  return String(spawned.details.sessionId)
}

// Lets the child end and returns its notice once the parent has answered it.
export async function finishChild (s: Stand, session: Session, child: string): Promise<string> {
  s.stub.releaseReply?.()
  const notice = await waitFor(`the notice of ${child}`, () => s.entries(session).find((entry) =>
    entry.type === 'custom_message' && entry.customType === 'subsession.completion' &&
    entry.details?.sessionId === child))
  await answered(s, session, `Subsession ${child} stopped working`)
  return String(notice.content)
}

// Waits until a message with this text woke the session and its run ended.
export async function answered (s: Stand, session: Session, text: string): Promise<void> {
  await waitFor(`the answer to «${text}»`, async () =>
    s.stub.journal.some((entry) => entry.kind === 'plain' && String(entry.lastUser).includes(text)) &&
    (await s.status(session)).isStreaming === false)
}
