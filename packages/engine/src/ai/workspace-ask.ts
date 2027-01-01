/**
 * Ask: a conversation with the person's AI, grounded in their own notes when
 * they bear on it, with numbered citations that open the note they came from.
 *
 * Every chat works in the open workspace: where the model can use tools it
 * searches and reads notes and proposes changes; where it cannot, it is sent
 * the passages search finds. A change of workspace or model starts a fresh
 * context for the next request. A chat reopened from its file goes on from
 * what was said in it, so "keep working on it" finds the note it made.
 *
 * The session is a small store rather than React state, so a streaming answer
 * re-renders the panel and not the whole shell, and a run outlives the editor
 * remounting when a cited note is opened. Each settled turn is handed to the
 * host to save (`AskDependencies.save`), one at a time, in order.
 */

import type {
  AiChatEvent,
  AiChatKnowledge,
  AiChatMessage,
  AiChatRequest,
  AiChatProgress,
  AiFactCheck,
  AiKnowledgeArticle,
  AiKnowledgeArticlePage,
  AiKnowledgeArticleRequest,
  AiTurnMessage,
  AiWorkspacePassage,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';
import { chatOnce } from './chat-once.js';
import { asksForStory, factCheckRequest, mergeAiKnowledge } from './ai-knowledge.js';
import { createChangeStore, type ChangeStore } from './ask-changes.js';
import { ASK_FAILED, askProblem } from './ask-access.js';
import type { AskStep } from './ask-tools.js';
import { askTurnContext, startAskTurn, type AskTurnFacts } from './ask-turn.js';
import type { AskWorkspace } from './ask-workspace.js';
import { citationParts, stripCitationMarkers } from './knowledge-citations.js';
import { searchTopic } from './search-topic.js';

export const ASK_SYSTEM_PROMPT =
  'You are a helpful assistant in DocBlocks, where the person keeps their notes as Markdown. ' +
  'Talk with them naturally and answer in plain, concise Markdown. A message may come with ' +
  "reference passages from the person's notes and knowledge catalogs: when they bear on it, " +
  'answer from them first. When they do not, or there are none, answer from what you know, ' +
  'and never say their notes contain something the passages do not show. If you are not sure ' +
  'of something, say so.';

/** Earlier turns sent with a message, so a follow-up can say "it". */
const HISTORY_TURNS = 8;
const HISTORY_ANSWER_CHARACTERS = 1_500;
/** All earlier turns together, so a long chat leaves room for passages on a small model. */
const HISTORY_CHARACTERS = 8_000;
export const ASK_QUESTION_CHARACTERS = 2_000;

/** A question that could not go on, for a reason the person can act on. */
class AskStopped extends Error {}
const ACCESS_CHANGED = 'The workspace or the model changed while this was being asked. Ask again.';

export type AskTurnStatus = 'searching' | 'answering' | 'done' | 'stopped' | 'error';

export interface AskTurn {
  readonly id: number;
  readonly question: string;
  readonly scopeKey?: string;
  readonly workspaceId?: string | null;
  readonly noteSave?: 'saving' | 'saved' | null;
  /** Markdown with `[n]` citations into `knowledge.evidence`. */
  readonly answer: string;
  readonly status: AskTurnStatus;
  readonly knowledge: AiChatKnowledge | null;
  readonly facts: AiFactCheck | null;
  readonly error: string | null;
  /** The answer stopped at the model's length limit. */
  readonly truncated: boolean;
  /**
   * What the model did to answer: the notes it read, its searches, the changes
   * it proposed. Present on a turn that ran with tools, even when empty; a
   * plain chat turn has none.
   */
  readonly steps?: readonly AskStep[];
  /** Earlier entries of the conversation left out because they no longer fit the model. */
  readonly historyTrimmed?: number;
  /** The turn was ended for taking more steps than one turn may. */
  readonly stepLimit?: boolean;
}

/** Entries a conversation's transcript is cut back to before it is sent. */
const TRANSCRIPT_ENTRIES = 400;

/**
 * What lets the model work in the workspace during a turn: read notes, search
 * them, and propose changes for the person to accept.
 */
export interface AskTools {
  readonly ai: { readonly runTurn: NonNullable<DocBlocksHostAiAPI['runTurn']> };
  /**
   * The workspace to work in, read when a message is sent. Null while there is
   * none to offer: the person has not allowed it, or it is not indexed yet.
   * The turn is then a plain chat.
   */
  readonly workspace: () => AskWorkspace | null;
  /** Facts for one turn, read when a message is sent: the date, the note that is open. */
  readonly context: () => AskTurnFacts;
  /**
   * What the person's knowledge catalogs hold for a question, held to the bar
   * a chat's passages are; null when no catalog is enabled. A turn's request
   * names no knowledge query, so each turn asks first. Absent where the host
   * cannot search catalogs.
   */
  readonly knowledge?: (question: string) => Promise<AiChatKnowledge | null>;
  /**
   * The catalogs' articles on a subject, best first, for the model to choose
   * what to read; null where the host cannot list them. With `readArticle`,
   * absent where the host cannot read articles at all.
   */
  readonly articles?: (query: string) => Promise<readonly AiKnowledgeArticle[] | null>;
  /** One page of a catalog article; null when it could not be read. */
  readonly readArticle?: (
    request: AiKnowledgeArticleRequest,
  ) => Promise<AiKnowledgeArticlePage | null>;
}

/**
 * How long a turn waits for catalog passages before going on without them. A
 * cold relevance model is worth waiting for; a search that hangs is not.
 */
const KNOWLEDGE_DEADLINE_MS = 20_000;

/** `work`'s value, or null when it fails or takes longer than `ms`. */
function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** How task facts are introduced to the model, when a question carries them. */
export const ASK_TASK_FACTS_PROMPT =
  "Facts from the person's task list, read from their files just now. They are exact: answer " +
  'questions about what is due, overdue or finished from them, and do not add tasks they do not list.';

/** The request for `question`, after the session's finished turns. */
export function askRequest(
  history: readonly AskTurn[],
  question: string,
  passages: readonly AiWorkspacePassage[],
  facts: string | null = null,
): AiChatRequest {
  const messages: AiChatMessage[] = [{ role: 'system', content: ASK_SYSTEM_PROMPT }];
  if (facts) messages.push({ role: 'system', content: `${ASK_TASK_FACTS_PROMPT}\n\n${facts}` });
  const earlier: AiChatMessage[][] = [];
  let characters = 0;
  for (const turn of history
    .filter((entry) => entry.status === 'done' && entry.answer.trim())
    .slice(-HISTORY_TURNS)
    .reverse()) {
    // Its numbers pointed at that turn's passages, which this one does not have.
    const answer = stripCitationMarkers(turn.answer).slice(0, HISTORY_ANSWER_CHARACTERS);
    characters += turn.question.length + answer.length;
    // The newest turns are kept; the oldest give way first.
    if (characters > HISTORY_CHARACTERS && earlier.length > 0) break;
    earlier.unshift([
      { role: 'user', content: turn.question },
      { role: 'assistant', content: answer },
    ]);
  }
  messages.push(...earlier.flat());
  messages.push({ role: 'user', content: question });
  return {
    messages,
    purpose: 'chat',
    // The subject, not the asking: a request's own words outrank what it is about.
    knowledgeQuery: searchTopic(question),
    knowledgeCitations: true,
    ...(passages.length ? { workspacePassages: [...passages] } : {}),
  };
}

/** A note title for a question: no trailing mark, no path characters, short. */
export function noteTitleFor(question: string): string {
  const title = question
    .replace(/[\\/:*?"<>|#^[\]\p{Cc}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  return title || 'Answer';
}

/** One run of an answer's text: plain, emphasised, code, or a citation. */
export type AnswerInline =
  | { readonly kind: 'text' | 'strong' | 'em' | 'code'; readonly text: string }
  | { readonly kind: 'cite'; readonly numbers: readonly number[] };

export type AnswerBlock =
  | { readonly kind: 'paragraph' | 'heading'; readonly inlines: readonly AnswerInline[] }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly items: readonly (readonly AnswerInline[])[];
    };

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/u;

function inlines(text: string): AnswerInline[] {
  const out: AnswerInline[] = [];
  for (const part of citationParts(text)) {
    if (typeof part !== 'string') {
      out.push({ kind: 'cite', numbers: part });
      continue;
    }
    for (const piece of part.split(INLINE)) {
      if (!piece) continue;
      if (piece.startsWith('`')) out.push({ kind: 'code', text: piece.slice(1, -1) });
      else if (piece.startsWith('**') || piece.startsWith('__')) {
        out.push({ kind: 'strong', text: piece.slice(2, -2) });
      } else if (INLINE.test(piece) && /^[*_]/u.test(piece)) {
        out.push({ kind: 'em', text: piece.slice(1, -1) });
      } else out.push({ kind: 'text', text: piece });
    }
  }
  return out;
}

const LIST_ITEM = /^\s{0,3}(?:([-*+])|(\d{1,3})[.)])\s+(.*)$/u;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/u;

/**
 * An answer's Markdown as blocks to render: paragraphs, headings and lists,
 * with emphasis, code and citations inline. Anything else reads as text, so
 * nothing a model writes becomes markup.
 */
export function answerBlocks(markdown: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', inlines: inlines(paragraph.join(' ')) });
    if (list) {
      blocks.push({ kind: 'list', ordered: list.ordered, items: list.items.map(inlines) });
    }
    paragraph = [];
    list = null;
  };
  for (const line of markdown.replace(/\r\n?/gu, '\n').split('\n')) {
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', inlines: inlines(heading[1] ?? '') });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = item[2] !== undefined;
      if (paragraph.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[3] ?? '');
      continue;
    }
    if (list && /^\s+\S/u.test(line)) {
      // A wrapped list item continues on an indented line.
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list) flush();
    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}

export interface AskGeneration {
  readonly progress: AiChatProgress | null;
  readonly startedAt: number;
  readonly lastActivityAt: number;
}

/** Where a conversation is saved: a chat file in the workspace it started in. */
export interface AskChat {
  readonly workspaceId: string;
  readonly path: string;
}

export interface AskSnapshot {
  readonly turns: readonly AskTurn[];
  /** Progress of the answer being written; null otherwise. */
  readonly generation: AskGeneration | null;
  /** The chat file this conversation is saved in; null until its first answer is saved. */
  readonly chat: AskChat | null;
  /** Opened from a saved chat, not started here: its earlier messages are sent only by choice. */
  readonly reopened?: boolean;
}

export interface AskPolicy {
  readonly workspaceId?: string | null;
  readonly key: string;
  readonly model: string;
  readonly current: () => boolean;
}

export interface AskDependencies {
  readonly policy?: AskPolicy;
  readonly ai: Pick<DocBlocksHostAiAPI, 'chat' | 'checkFacts'>;
  /** Passages for the question, found by meaning; empty when none are. */
  readonly findPassages: (question: string) => Promise<readonly AiWorkspacePassage[]>;
  /** Facts from the task list to answer from too; null or absent when there are none. */
  readonly facts?: () => string | null;
  /** Absent where the host or the chosen model cannot run a turn with tools. */
  readonly tools?: AskTools;
  /**
   * Save a settled turn (answered, or stopped part way with some answer) to
   * the conversation's chat file, `chat`, or a new one when it is null.
   * Resolves with where it was saved, or null when it was not. Calls never
   * overlap: the next waits for this one.
   */
  readonly save?: (turn: AskTurn, chat: AskChat | null) => Promise<AskChat | null>;
}

export interface WorkspaceAskSession {
  getSnapshot(): AskSnapshot;
  subscribe(listener: () => void): () => void;
  /** Point the session at the shell's current AI and index. */
  configure(dependencies: AskDependencies): void;
  /** Ask `question`; ignored while a turn is running or when it is blank. */
  ask(question: string): Promise<void>;
  stop(): void;
  /** Forget the session's turns, stopping a running one; the next answer starts a new chat. */
  clear(): void;
  /** Show a saved conversation, stopping a running one; new turns are added to its file. */
  restore(turns: readonly AskTurn[], chat: AskChat): void;
  /** The chat file moved (renamed) or is gone (null: the next answer starts a new one). */
  moveChat(from: string, to: string | null): void;
  /** The question being typed, kept while the panel remounts with the editor. */
  draft: string;
  dismissFailure(id: number): void;
  claimNote(id: number): boolean;
  finishNote(id: number, saved: boolean): void;
  /** The changes the model has proposed in this conversation. */
  readonly changes: ChangeStore;
}

const EMPTY: AskSnapshot = { turns: [], generation: null, chat: null };

/** A saved chat as a transcript: what was said, not the tool calls behind it. */
const said = (turns: readonly AskTurn[]): AiTurnMessage[] =>
  turns.flatMap((turn): AiTurnMessage[] =>
    turn.answer.trim()
      ? [
          { role: 'user', content: turn.question },
          { role: 'assistant', content: stripCitationMarkers(turn.answer) },
        ]
      : [],
  );

export function createWorkspaceAskSession(): WorkspaceAskSession {
  let snapshot = EMPTY;
  let dependencies: AskDependencies | null = null;
  let controller: AbortController | null = null;
  let nextId = 1;
  const listeners = new Set<() => void>();
  const publish = (next: AskSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const update = (id: number, change: Partial<AskTurn>) =>
    publish({
      ...snapshot,
      turns: snapshot.turns.map((turn) => (turn.id === id ? { ...turn, ...change } : turn)),
    });
  const running = () =>
    snapshot.turns.some((turn) => turn.status === 'searching' || turn.status === 'answering');
  /** Bumped by clear and restore, so a save for the conversation before is not adopted. */
  let conversation = 0;
  let saving: Promise<void> = Promise.resolve();
  const changes = createChangeStore();
  /**
   * The conversation as turns with tools returned it: tool calls and results
   * included, kept exactly so the model's prompt cache holds. A plain chat
   * turn adds its question and answer, so the two kinds can follow each other.
   */
  let transcript: AiTurnMessage[] = [];
  let lastKey: string | undefined;
  /** Names the conversation to the host's prompt cache; nothing is stored under it. */
  let conversationKey: string | null = null;
  const remember = (entries: readonly AiTurnMessage[]) => {
    transcript.push(...entries);
    // Cut at a question, so no tool result is left without the call before it.
    while (transcript.length > TRANSCRIPT_ENTRIES) {
      const next = transcript.findIndex((entry, index) => index > 0 && entry.role === 'user');
      if (next < 0) break;
      transcript = transcript.slice(next);
    }
  };
  const checkFacts = async (
    deps: AskDependencies,
    id: number,
    text: string,
    knowledge: AiChatKnowledge | null,
    question: string,
  ) => {
    // Only an answer that drew on sources is checked against them: a chat
    // answer from what the model knows would flag every detail. A story is
    // invented on purpose, whatever it drew on.
    const request =
      knowledge?.outcome === 'used' && deps.ai.checkFacts && !asksForStory(question)
        ? factCheckRequest(text, knowledge, question, true)
        : null;
    if (!request || !deps.ai.checkFacts) return;
    const checked = await deps.ai.checkFacts(request).catch(() => null);
    if (checked?.ok && snapshot.turns.some((turn) => turn.id === id)) {
      update(id, { facts: checked.value });
    }
  };

  /** One turn in which the model works in the workspace through tools. */
  const runToolTurn = async (
    deps: AskDependencies,
    tools: AskTools,
    workspace: AskWorkspace,
    id: number,
    question: string,
    run: AbortController,
  ) => {
    const of = conversation;
    const startedAt = Date.now();
    publish({
      ...snapshot,
      generation: { progress: null, startedAt, lastActivityAt: startedAt },
    });
    let answer = '';
    const steps: AskStep[] = [];
    conversationKey ??= `ask-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    // The catalogs first: the passages they hold for the question go in with
    // it, and so does a list of their articles for the model to choose from.
    let references: AiChatKnowledge | null = null;
    let articles: readonly AiKnowledgeArticle[] | null = null;
    if (tools.knowledge || tools.articles) {
      const topic = searchTopic(question);
      [references, articles] = await Promise.all([
        tools.knowledge ? withinDeadline(tools.knowledge(topic), KNOWLEDGE_DEADLINE_MS) : null,
        tools.articles ? withinDeadline(tools.articles(topic), KNOWLEDGE_DEADLINE_MS) : null,
      ]);
      if (run.signal.aborted || of !== conversation) return;
      if (deps.policy && !deps.policy.current()) throw new AskStopped(ACCESS_CHANGED);
      update(id, { status: 'answering' });
    }
    const listArticles = tools.articles;
    const readArticle = tools.readArticle;
    const turn = startAskTurn({
      ai: tools.ai,
      workspace,
      changes,
      turnId: id,
      question,
      history: [...transcript],
      references,
      // A host that listed nothing cannot read anything either: no tools for it.
      ...(articles && listArticles && readArticle
        ? { articles: { articles, search: listArticles, read: readArticle } }
        : {}),
      current: () => !run.signal.aborted && of === conversation && deps.policy?.current() !== false,
      ...(deps.policy ? { model: deps.policy.model, scopeKey: deps.policy.key } : {}),
      context: askTurnContext(tools.context()),
      conversationId: conversationKey,
      onUpdate(event) {
        if (run.signal.aborted || of !== conversation) return;
        const now = Date.now();
        if (event.kind === 'progress') {
          publish({
            ...snapshot,
            generation: { progress: event.progress, startedAt, lastActivityAt: now },
          });
          return;
        }
        if (event.kind === 'delta') {
          answer += event.text;
          update(id, { answer });
        } else if (event.kind === 'step') {
          steps.push(event.step);
          update(id, { steps: [...steps] });
        } else if (event.kind === 'started' && event.historyTrimmed > 0) {
          update(id, { historyTrimmed: event.historyTrimmed });
        }
        if (snapshot.generation) {
          publish({ ...snapshot, generation: { ...snapshot.generation, lastActivityAt: now } });
        }
      },
    });
    run.signal.addEventListener('abort', () => turn.cancel(), { once: true });
    const result = await turn.done;
    if (controller === run) controller = null;
    // A new or reopened conversation has taken the session: this one's turn is not part of it.
    if (of !== conversation) return;
    if (result.kind === 'error') {
      if (!run.signal.aborted) changes.discardTurn(id);
      // Do not replay a failed tool request on retry.
      if (run.signal.aborted) return;
      publish({ ...snapshot, generation: null });
      update(id, {
        status: 'error',
        // The host's wording for this is about a selection; here it is the chat that grew.
        error:
          result.error.code === 'budget-exceeded'
            ? 'This chat, with what was read for it, is more than the model can take in at once. Start a new chat, or ask about less at a time.'
            : askProblem(result.error),
        steps: result.steps,
        knowledge: result.knowledge,
      });
      return;
    }
    const { completion } = result;
    remember(completion.append);
    if (run.signal.aborted) {
      // Stopped by the person: what was written so far is kept with the chat.
      update(id, { steps: result.steps, knowledge: result.knowledge });
      const stopped = snapshot.turns.find((entry) => entry.id === id);
      if (stopped?.status === 'stopped' && stopped.answer.trim()) save(stopped, deps);
      return;
    }
    publish({ ...snapshot, generation: null });
    const text = completion.text.trim() || answer.trim();
    update(id, {
      status: completion.finishReason === 'cancelled' ? 'stopped' : 'done',
      answer: text,
      truncated: completion.finishReason === 'length',
      knowledge: result.knowledge,
      steps: result.steps,
      ...(completion.finishReason === 'tool-limit' ? { stepLimit: true } : {}),
    });
    const settled = snapshot.turns.find((entry) => entry.id === id);
    if (settled && text) save(settled, deps);
    if (settled?.status === 'done' && !result.steps.some((step) => step.kind === 'staged'))
      await checkFacts(deps, id, text, result.knowledge, question);
  };
  const save = (turn: AskTurn, deps: AskDependencies) => {
    const store = deps.save;
    if (!store) return;
    const of = conversation;
    saving = saving
      .then(async () => {
        if (of !== conversation) return;
        const chat = await store(turn, snapshot.chat);
        if (chat && of === conversation) publish({ ...snapshot, chat });
      })
      .catch(() => undefined);
  };

  return {
    draft: '',
    changes,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    configure(next) {
      dependencies = next;
    },
    claimNote(id) {
      const turn = snapshot.turns.find((entry) => entry.id === id);
      if (!turn || turn.status !== 'done' || turn.noteSave) return false;
      update(id, { noteSave: 'saving' });
      return true;
    },
    finishNote(id, saved) {
      update(id, { noteSave: saved ? 'saved' : null });
    },
    dismissFailure(id) {
      if (!snapshot.turns.some((t) => t.id === id && t.status === 'error')) return;
      changes.discardTurn(id);
      publish({ ...snapshot, turns: snapshot.turns.filter((t) => t.id !== id) });
    },
    async ask(raw) {
      const question = raw.trim().slice(0, ASK_QUESTION_CHARACTERS);
      const deps = dependencies;
      if (!question || !deps || running()) return;
      const policy = deps.policy;
      const key = policy?.key;
      // A chat reopened from its file goes on from what was said in it, when it is
      // saved in the workspace this question uses: the file is that workspace's
      // own, which the model could read anyway. Its turns join this context.
      if (
        key !== undefined &&
        lastKey === undefined &&
        snapshot.reopened &&
        snapshot.chat?.workspaceId === policy?.workspaceId &&
        snapshot.turns.every((turn) => turn.scopeKey === undefined)
      ) {
        transcript = said(snapshot.turns);
        lastKey = key;
        publish({ ...snapshot, turns: snapshot.turns.map((turn) => ({ ...turn, scopeKey: key })) });
      }
      // Never send an old transcript, tool reply or cached conversation across an access change.
      if (key !== lastKey) {
        transcript = [];
        conversationKey = null;
        lastKey = key;
      }
      let start = snapshot.turns.length;
      while (start && snapshot.turns[start - 1]?.scopeKey === key) start--;
      const history = snapshot.turns.slice(start);
      const id = nextId++;
      const run = new AbortController();
      controller = run;
      try {
        if (policy && !policy.current()) throw new AskStopped(ACCESS_CHANGED);
        // Null while there is none to offer (no workspace, or not indexed yet): the
        // question is then answered from the passages search finds, if any.
        const workspace = deps.tools?.workspace() ?? null;
        publish({
          ...snapshot,
          turns: [
            ...snapshot.turns,
            {
              id,
              question,
              ...(key ? { scopeKey: key, workspaceId: policy?.workspaceId ?? null } : {}),
              answer: '',
              // With tools the model looks for itself; only the catalogs are searched first.
              status:
                workspace && !deps.tools?.knowledge && !deps.tools?.articles
                  ? 'answering'
                  : 'searching',
              knowledge: null,
              facts: null,
              error: null,
              truncated: false,
              ...(workspace ? { steps: [] } : {}),
            },
          ],
        });
        if (deps.tools && workspace) {
          await runToolTurn(deps, deps.tools, workspace, id, question, run);
          return;
        }
        const passages = await deps.findPassages(searchTopic(question)).catch(() => []);
        if (run.signal.aborted) return;
        if (policy && !policy.current()) throw new AskStopped(ACCESS_CHANGED);
        const facts = deps.facts?.() ?? null;
        const startedAt = Date.now();
        update(id, { status: 'answering' });
        publish({
          ...snapshot,
          generation: { progress: null, startedAt, lastActivityAt: startedAt },
        });
        let answer = '';
        let knowledge: AiChatKnowledge | null = null;
        const onEvent = (event: AiChatEvent) => {
          if (run.signal.aborted) return;
          const now = Date.now();
          if (event.kind === 'knowledge') {
            knowledge = mergeAiKnowledge(knowledge, event.knowledge);
            update(id, { knowledge });
          } else if (event.kind === 'delta') {
            answer += event.text;
            update(id, { answer });
          } else if (event.kind === 'progress') {
            publish({
              ...snapshot,
              generation: { progress: event.progress, startedAt, lastActivityAt: now },
            });
            return;
          }
          if (snapshot.generation) {
            publish({ ...snapshot, generation: { ...snapshot.generation, lastActivityAt: now } });
          }
        };
        const request = askRequest(history, question, passages, facts);
        const outcome = await chatOnce(
          deps.ai,
          { ...request, ...(policy ? { model: policy.model } : {}) },
          run.signal,
          onEvent,
        );
        if (controller === run) controller = null;
        if (run.signal.aborted && outcome.kind !== 'ok') {
          // Stopped by the person: what was written so far is kept with the chat.
          const stopped = snapshot.turns.find((entry) => entry.id === id);
          if (stopped?.status === 'stopped' && stopped.answer.trim()) save(stopped, deps);
          return;
        }
        publish({ ...snapshot, generation: null });
        if (outcome.kind === 'cancelled') {
          update(id, { status: 'stopped' });
          return;
        }
        if (outcome.kind === 'error') {
          update(id, { status: 'error', error: askProblem(outcome.error) });
          return;
        }
        const text = outcome.text.trim() || answer.trim();
        if (!text) {
          update(id, {
            status: 'error',
            error: 'AI returned an empty answer. Try a shorter question or another model.',
          });
          return;
        }
        update(id, { status: 'done', answer: text, knowledge, truncated: outcome.truncated });
        const settled = snapshot.turns.find((entry) => entry.id === id);
        if (settled && text) {
          save(settled, deps);
          // So a later turn with tools knows what was said in this one.
          remember([
            { role: 'user', content: question },
            { role: 'assistant', content: stripCitationMarkers(text) },
          ]);
        }
        await checkFacts(deps, id, text, knowledge, question);
      } catch (error: unknown) {
        if (run.signal.aborted) return;
        changes.discardTurn(id);
        const failed: AskTurn = {
          id,
          question,
          ...(key ? { scopeKey: key, workspaceId: policy?.workspaceId ?? null } : {}),
          answer: '',
          knowledge: null,
          facts: null,
          status: 'error',
          truncated: false,
          // Anything else thrown here is this code's fault, and its text is not for people.
          error: error instanceof AskStopped ? error.message : ASK_FAILED,
        };
        if (controller === run) controller = null;
        const others = snapshot.turns.filter((t) => t.id !== id);
        publish({ ...snapshot, generation: null, turns: [...others, failed] });
      }
    },
    stop() {
      controller?.abort();
      controller = null;
      const stopped = snapshot.turns.map((turn) =>
        turn.status === 'searching' || turn.status === 'answering'
          ? { ...turn, status: 'stopped' as const }
          : turn,
      );
      publish({ ...snapshot, turns: stopped, generation: null });
    },
    clear() {
      controller?.abort();
      controller = null;
      conversation += 1;
      lastKey = undefined;
      transcript = [];
      conversationKey = null;
      changes.reset();
      publish(EMPTY);
    },
    restore(turns, chat) {
      controller?.abort();
      controller = null;
      conversation += 1;
      lastKey = undefined;
      transcript = said(turns);
      conversationKey = null;
      changes.reset();
      const ids = turns.map(() => nextId++);
      publish({
        turns: turns.map((turn, index) => ({ ...turn, id: ids[index]! })),
        generation: null,
        chat,
        reopened: true,
      });
    },
    moveChat(from, to) {
      if (snapshot.chat?.path !== from) return;
      if (to === null) conversation += 1;
      publish({ ...snapshot, chat: to === null ? null : { ...snapshot.chat, path: to } });
    },
  };
}
