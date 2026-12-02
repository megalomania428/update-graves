import { ASK_USER_OTHER_TEXT_MAX_LENGTH, type AskUserAnswer, type AskUserQuestion, type AskUserSubmission } from "../../shared/apiTypes";

/**
 * What the user has entered for one question but has not submitted yet. Kept in
 * the browser because the daemon owns "there is an open ask" while the browser
 * owns "what I have typed so far".
 */
export interface AskDraftAnswer {
  values: string[];
  otherText?: string;
  /** Custom text set aside while Custom is unselected: restored on reselect, never submitted. */
  keptOtherText?: string;
}

/** Draft answers of one ask, keyed by question id. */
export type AskDraftAnswers = Record<string, AskDraftAnswer>;

const draftStoragePrefix = "pi-web:ask-draft:";
// Drafts of asks closed elsewhere are never cleared explicitly, so they expire.
const draftTtlMs = 7 * 24 * 60 * 60 * 1000;

/** The stored form of a draft; drafts saved before expiry existed carry no `savedAt`. */
interface StoredAskDraft {
  savedAt?: number;
  answers: AskDraftAnswers;
}

function draftStorageKey(sessionId: string, askId: string): string {
  return `${draftStoragePrefix}${sessionId}:${askId}`;
}

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Read the stored draft. Any unreadable or malformed payload yields an empty
 * draft: a half-typed answer set is a convenience, never a reason to fail
 * rendering the questions.
 */
export function loadAskDraft(sessionId: string, askId: string, storage = browserStorage(), now = Date.now()): AskDraftAnswers {
  try {
    const key = draftStorageKey(sessionId, askId);
    const stored = storage?.getItem(key);
    if (stored === null || stored === undefined) return {};
    const draft = storedDraftFromJson(stored);
    if (draft === undefined) return {};
    if (isExpiredDraft(draft, now)) {
      storage?.removeItem(key);
      return {};
    }
    return draft.answers;
  } catch {
    return {};
  }
}

export function saveAskDraft(sessionId: string, askId: string, answers: AskDraftAnswers, storage = browserStorage(), now = Date.now()): void {
  try {
    const entries = Object.entries(answers).filter(([, answer]) => hasDraftContent(answer));
    if (entries.length === 0) storage?.removeItem(draftStorageKey(sessionId, askId));
    else storage?.setItem(draftStorageKey(sessionId, askId), JSON.stringify({ savedAt: now, answers: Object.fromEntries(entries) }));
  } catch {
    // Ignore localStorage quota/privacy errors.
  }
}

export function clearAskDraft(sessionId: string, askId: string, storage = browserStorage()): void {
  try {
    storage?.removeItem(draftStorageKey(sessionId, askId));
  } catch {
    // Ignore localStorage quota/privacy errors.
  }
}

/**
 * Drop expired and unreadable drafts and stamp legacy ones with the current
 * time, so drafts of asks closed in another tab, by a plain message, or together
 * with their session do not pile up in the browser.
 */
export function sweepAskDrafts(storage = browserStorage(), now = Date.now()): void {
  try {
    if (storage === undefined) return;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(draftStoragePrefix) === true) keys.push(key);
    }
    for (const key of keys) {
      try {
        sweepAskDraft(storage, key, now);
      } catch {
        // Ignore localStorage quota/privacy errors; the remaining drafts are still swept.
      }
    }
  } catch {
    // Ignore localStorage quota/privacy errors.
  }
}

function sweepAskDraft(storage: Storage, key: string, now: number): void {
  const stored = storage.getItem(key);
  const draft = stored === null ? undefined : parseStoredDraft(stored);
  if (draft === undefined || !Object.values(draft.answers).some(hasDraftContent) || isExpiredDraft(draft, now)) {
    storage.removeItem(key);
  } else if (draft.savedAt === undefined || draft.savedAt > now) {
    // Legacy drafts and stamps from a clock since moved back start a fresh term.
    storage.setItem(key, JSON.stringify({ savedAt: now, answers: draft.answers }));
  }
}

function hasDraftContent(answer: AskDraftAnswer): boolean {
  return answer.values.length > 0 || (answer.otherText ?? "") !== "" || (answer.keptOtherText ?? "") !== "";
}

function isExpiredDraft(draft: StoredAskDraft, now: number): boolean {
  return draft.savedAt !== undefined && now - draft.savedAt > draftTtlMs;
}

function parseStoredDraft(stored: string): StoredAskDraft | undefined {
  try {
    return storedDraftFromJson(stored);
  } catch {
    return undefined;
  }
}

function storedDraftFromJson(stored: string): StoredAskDraft | undefined {
  const parsed: unknown = JSON.parse(stored);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record: Record<string, unknown> = { ...parsed };
  const savedAt = record["savedAt"];
  // A legacy draft is the bare answers map; its question values are never numbers.
  if (typeof savedAt !== "number") return { answers: draftAnswersFromValue(record) };
  return { savedAt, answers: draftAnswersFromValue(record["answers"]) };
}

function draftAnswersFromValue(value: unknown): AskDraftAnswers {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const answers: AskDraftAnswers = {};
  for (const [id, entry] of Object.entries(value)) {
    const answer = draftAnswerFromValue(entry);
    if (answer !== undefined) answers[id] = answer;
  }
  return answers;
}

function draftAnswerFromValue(value: unknown): AskDraftAnswer | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record: Record<string, unknown> = { ...value };
  const values = record["values"];
  const otherText = record["otherText"];
  const keptOtherText = record["keptOtherText"];
  if (!Array.isArray(values) || !values.every((entry) => typeof entry === "string")) return undefined;
  if (otherText !== undefined && typeof otherText !== "string") return undefined;
  if (keptOtherText !== undefined && typeof keptOtherText !== "string") return undefined;
  return {
    values: [...values],
    ...(otherText === undefined ? {} : { otherText }),
    ...(keptOtherText === undefined ? {} : { keptOtherText }),
  };
}

/**
 * How many questions the draft currently answers. A question counts as answered
 * exactly when {@link toSubmission} would send an answer for it, so the progress
 * the user reads matches what the model is told.
 */
export function answeredCount(questions: readonly AskUserQuestion[], answers: AskDraftAnswers): number {
  return questions.filter((question) => submittableAnswer(question, answers[question.id]) !== undefined).length;
}

/** The questions left untouched, in the order they were asked. */
export function unansweredQuestions(questions: readonly AskUserQuestion[], answers: AskDraftAnswers): AskUserQuestion[] {
  return questions.filter((question) => submittableAnswer(question, answers[question.id]) === undefined);
}

/**
 * The submission for the current draft: one answer per answered question, and
 * nothing for the untouched ones, since an empty answer and an untouched
 * question mean the same thing to the daemon.
 */
export function toSubmission(questions: readonly AskUserQuestion[], answers: AskDraftAnswers): AskUserSubmission {
  const submitted: AskUserAnswer[] = [];
  for (const question of questions) {
    const answer = submittableAnswer(question, answers[question.id]);
    if (answer !== undefined) submitted.push(answer);
  }
  return { answers: submitted };
}

/**
 * Normalize one draft entry against the question it answers, or `undefined` when
 * it says nothing. The draft is browser-local storage that a previous version of
 * the app, another tab, or a user could have left in a shape the question no
 * longer accepts, so values the question does not offer are dropped and a
 * single-select question keeps only its first selection rather than sending a
 * submission the daemon would reject as a whole.
 */
function submittableAnswer(question: AskUserQuestion, answer: AskDraftAnswer | undefined): AskUserAnswer | undefined {
  if (answer === undefined) return undefined;
  const offered = new Set(question.options.map((option) => option.value));
  const values = [...new Set(answer.values)].filter((value) => offered.has(value));
  const otherText = normalizedOtherText(answer.otherText);
  if (question.multiple !== true && values.length + (otherText === undefined ? 0 : 1) > 1) {
    const single = values[0];
    if (single !== undefined) return { id: question.id, values: [single] };
    return otherText === undefined ? undefined : { id: question.id, values: [], otherText };
  }
  if (values.length === 0 && otherText === undefined) return undefined;
  return { id: question.id, values, ...(otherText === undefined ? {} : { otherText }) };
}

function normalizedOtherText(otherText: string | undefined): string | undefined {
  if (otherText === undefined) return undefined;
  const trimmed = otherText.trim().slice(0, ASK_USER_OTHER_TEXT_MAX_LENGTH);
  return trimmed === "" ? undefined : trimmed;
}
