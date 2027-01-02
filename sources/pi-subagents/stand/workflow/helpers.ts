// cspell:ignore LISTSUBS subsessions
import { jsonLines, waitFor, type Entry, type WebStand } from '../lib/stand.ts'
import { answerText, doneLines, launch, parentAnswers, parentIdle } from '../lib/runs.ts'

// Starts a workflow without `async` and gives the id its call answered with.
export async function startWorkflow (s: WebStand, workflowScript: string): Promise<string> {
  const before = doneLines(s).length
  await s.send(launch({ workflowScript }))
  const done = await waitFor('the workflow call to return', () => doneLines(s)[before])
  const id = /Started background workflow ([0-9a-f-]{36})\./.exec(answerText(done))?.[1]
  if (id === undefined) throw new Error(`the call names no workflow: ${answerText(done)}`)
  return id
}

// The messages about the end of workflows in the file of the parent.
export function workflowEnds (s: WebStand): Entry[] {
  return jsonLines(s.parentFile).filter((entry) => entry.type === 'custom_message' &&
    entry.customType === 'pi-subagents.workflow-end')
}

// The end of the workflow and the turn of the parent it woke.
export async function awaitWorkflowEnd (s: WebStand): Promise<string> {
  const end = await waitFor('the message about the end', () => workflowEnds(s)[0])
  const content = String(end.content)
  await waitFor('the parent to answer that message', () => parentAnswers(s, 'PARENT_IDLE').some((line) =>
    answerText(line).includes(content.split('\n')[0])))
  return content
}

// What list_subsessions answers the parent now.
export async function listed (s: WebStand): Promise<string> {
  await parentIdle(s)
  const before = parentAnswers(s, 'PARENT_LISTED').length
  await s.send('LISTSUBS')
  return answerText(await waitFor('list_subsessions', () => parentAnswers(s, 'PARENT_LISTED')[before]))
}

// Any message of the upstream notifiers would wake the parent a second time.
export function upstreamNotices (s: WebStand): Entry[] {
  return jsonLines(s.parentFile).filter((entry) => entry.type === 'custom_message' &&
    ['subagent-notify', 'subagent-incremental-child-notify'].includes(entry.customType))
}
