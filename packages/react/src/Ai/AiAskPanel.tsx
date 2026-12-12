import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useEditorContext } from '@bendyline/squisq-editor-react';
import {
  parseWorkspacePassageUri,
  type AiChatEvidence,
  type AiWorkspacePassage,
  type DocBlocksHostAiAPI,
  type WorkspacePassageReference,
} from '@bendyline/docblocks/host';

import { askBlocker, type AskAccess, type AskScope } from './ask-access.js';
import { aiRunsRemotely } from './workspace-grounding.js';
import { ChatsIcon, CloseIcon } from '../icons.js';
import { AiGenerationStatus } from './AiGenerationStatus.js';
import { AskChatList, type AskChats } from './AskChatList.js';
import { AiFactsIndicator, AiKnowledgeIndicator } from './AiKnowledgeIndicator.js';
import { AskActivity } from './AskActivity.js';
import { TurnChanges } from './AskChanges.js';
import { TurnProposalsBlock } from './AskProposals.js';
import type { ChangeTarget, StagedChange } from './ask-changes.js';
import { resetAskProposals, type AskActions } from './ask-proposals.js';
import { citationsToFootnotes, stripCitationMarkers } from './knowledge-citations.js';
import {
  ASK_QUESTION_CHARACTERS,
  answerBlocks,
  createWorkspaceAskSession,
  noteTitleFor,
  type AnswerInline,
  type AskDependencies,
  type AskTools,
  type AskTurn,
  type WorkspaceAskSession,
} from './workspace-ask.js';

/** Why answers do not draw on the workspace yet, and the one step that lets them. */
export type AskNotice =
  | {
      readonly kind: 'grounding-off';
      readonly remote: boolean;
      /** The model could read whole notes here, not only be sent passages from them. */
      readonly reads?: boolean;
      readonly onAllow: () => void;
    }
  | { readonly kind: 'semantic-off'; readonly onAllow: () => void }
  | { readonly kind: 'not-ready'; readonly message: string; readonly onOpenSettings?: () => void };

export interface AiAskPanelProps {
  access?: AskAccess;
  /**
   * Where the conversation lives: the shell's, so it outlives this panel when
   * the editor remounts for another note. Filled on first open.
   */
  sessionHolder: { current: WorkspaceAskSession | null };
  ai: Pick<DocBlocksHostAiAPI, 'chat' | 'checkFacts'>;
  /** Passages for a question, found by meaning across the workspace. */
  findPassages: (question: string) => Promise<readonly AiWorkspacePassage[]>;
  /** Null when answers can draw on the workspace. The chat works either way. */
  notice: AskNotice | null;
  /** How much of the workspace meaning search covers, while that is incomplete. */
  coverage: string | null;
  /** Saved chats in the open workspace; absent where chats are not saved. */
  chats?: AskChats;
  /**
   * Where the chat list shows: behind a Chats button (`toggle`, the side
   * panel), or beside the conversation, with the button only when the page
   * is too narrow for both (`beside`, the Ask page).
   */
  chatList?: 'toggle' | 'beside';
  /** Opens a cited note at its lines; `passage` is the text the model was shown. */
  onOpenNote: (reference: WorkspacePassageReference, passage: string) => void;
  /** Writes a new note named for `title`, built for the path it lands at, and opens it. */
  onSaveNote: (title: string, markdownFor: (path: string) => string) => Promise<void>;
  onClose: () => void;
  /**
   * Inside the editor (the side panel): answers can be inserted into the
   * document. False for the Ask page, where there is no document to insert into.
   */
  inEditor?: boolean;
  /** Facts from the task list to answer from, alongside the notes. */
  facts?: () => string | null;
  /** Saves each settled turn to the conversation's chat file; absent: chats are not saved. */
  save?: AskDependencies['save'];
  /**
   * Carries out the tasks and notes Ask suggests after a plain chat answer,
   * once the person confirms each. Absent: no suggestions are offered. An
   * answer that came from a turn with tools proposes its own changes instead.
   */
  actions?: AskActions;
  /**
   * Lets the model read the workspace and propose changes to it. Absent where
   * the host or the chosen model cannot: Ask is then a chat grounded in the
   * passages search finds.
   */
  tools?: AskTools;
  /** The open workspace and what carries out a proposed change there once it is accepted. */
  changeTarget?: ChangeTarget;
  /** Opens a note a change created, edited or moved. */
  onOpenPath?: (path: string) => void;
  /** Told after an accepted change is written, to record it with the saved chat. */
  onChangeAccepted?: (change: StagedChange) => void;
}

/** Inserting an answer into the open document; null where there is none. */
interface AnswerInsert {
  readonly markdownSource: string;
  readonly fileName: string | null;
  readonly insert: (markdown: string) => boolean;
}

const AnswerInsertContext = createContext<AnswerInsert | null>(null);

/** Provides insertion from the editor the panel is docked in. */
function EditorAnswerInsert({ children }: { children: ReactNode }) {
  const { insertBlockAfterCursor, markdownSource, fileName } = useEditorContext();
  const value = useMemo<AnswerInsert>(
    () => ({
      markdownSource,
      fileName: fileName ?? null,
      insert: (markdown) => insertBlockAfterCursor(() => markdown, { placement: 'afterBlock' }),
    }),
    [insertBlockAfterCursor, markdownSource, fileName],
  );
  return <AnswerInsertContext.Provider value={value}>{children}</AnswerInsertContext.Provider>;
}

function Inline({
  part,
  evidence,
  onCite,
}: {
  part: AnswerInline;
  evidence: readonly AiChatEvidence[];
  onCite: (n: number) => void;
}) {
  if (part.kind === 'cite') {
    return (
      <span className="db-ai-ask-cites">
        {part.numbers.map((n) => {
          const passage = evidence[n - 1];
          if (!passage) return null;
          const note = passage.uri ? parseWorkspacePassageUri(passage.uri) : null;
          const label = `Source ${n}: ${passage.title || 'untitled'}`;
          return note ? (
            <button
              key={n}
              type="button"
              className="db-ai-ask-cite"
              aria-label={`${label}. Open the note.`}
              title={passage.title}
              onClick={() => onCite(n)}
            >
              {n}
            </button>
          ) : (
            <span key={n} className="db-ai-ask-cite" title={passage.title} aria-label={label}>
              {n}
            </span>
          );
        })}
      </span>
    );
  }
  if (part.kind === 'strong') return <strong>{part.text}</strong>;
  if (part.kind === 'em') return <em>{part.text}</em>;
  if (part.kind === 'code') return <code>{part.text}</code>;
  return <>{part.text}</>;
}

function Answer({
  turn,
  onOpenNote,
}: {
  turn: AskTurn;
  onOpenNote: AiAskPanelProps['onOpenNote'];
}) {
  const evidence = turn.knowledge?.outcome === 'used' ? turn.knowledge.evidence : [];
  const onCite = (n: number) => {
    const passage = evidence[n - 1];
    const note = passage?.uri ? parseWorkspacePassageUri(passage.uri) : null;
    if (passage && note) onOpenNote(note, passage.text);
  };
  const render = (parts: readonly AnswerInline[]) =>
    parts.map((part, index) => (
      <Inline key={index} part={part} evidence={evidence} onCite={onCite} />
    ));
  return (
    <div className="db-ai-ask-answer">
      {answerBlocks(turn.answer).map((block, index) => {
        if (block.kind === 'list') {
          const items = block.items.map((item, at) => <li key={at}>{render(item)}</li>);
          return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
        }
        return block.kind === 'heading' ? (
          <h3 key={index}>{render(block.inlines)}</h3>
        ) : (
          <p key={index}>{render(block.inlines)}</p>
        );
      })}
    </div>
  );
}

function TurnActions({
  session,
  turn,
  onSaveNote,
}: {
  session: WorkspaceAskSession;
  turn: AskTurn;
  onSaveNote: AiAskPanelProps['onSaveNote'];
}) {
  const editor = useContext(AnswerInsertContext);
  const [message, setMessage] = useState<string | null>(null);
  const used = turn.knowledge?.outcome === 'used' ? turn.knowledge : null;
  const names = new Map(used?.sources.map((source) => [source.catalogId, source.name]) ?? []);
  const withSources = (document: string, path: string | null) =>
    used
      ? citationsToFootnotes(turn.answer, used.evidence, names, document, path)
      : stripCitationMarkers(turn.answer);

  const insert = () => {
    if (!editor) return;
    const markdown = withSources(editor.markdownSource, editor.fileName);
    const inserted = editor.insert(markdown);
    setMessage(
      inserted
        ? 'Inserted after the block holding the cursor.'
        : 'Switch to Write or Source to insert the answer.',
    );
  };
  const save = async () => {
    if (!session.claimNote(turn.id)) return;
    setMessage(null);
    const title = noteTitleFor(turn.question);
    try {
      await onSaveNote(title, (path) => `# ${title}\n\n${withSources('', path)}\n`);
      session.finishNote(turn.id, true);
    } catch {
      session.finishNote(turn.id, false);
      setMessage('The note could not be saved. Check the folder and try again.');
    }
  };
  return (
    <div className="db-ai-ask-actions">
      {editor && (
        <button type="button" onClick={insert}>
          Insert into document
        </button>
      )}
      <button type="button" disabled={!!turn.noteSave} onClick={() => void save()}>
        {turn.noteSave === 'saved'
          ? 'Note saved'
          : turn.noteSave === 'saving'
            ? 'Saving…'
            : 'Save as note'}
      </button>
      {message && (
        <p className="db-ai-note" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

function NoticeBlock({ notice }: { notice: AskNotice }) {
  if (notice.kind === 'grounding-off') {
    return (
      <div className="db-ai-ask-notice">
        <p>
          {notice.reads
            ? 'Your AI cannot read or change this workspace yet. '
            : 'Answers do not draw on this workspace yet. '}
          {notice.remote
            ? notice.reads
              ? 'It runs remotely, so the notes it reads would be sent to it.'
              : 'Your AI provider runs remotely, so passages from your notes would be sent to it.'
            : 'Your AI runs on this device, so your notes stay here.'}
        </p>
        <button type="button" onClick={notice.onAllow}>
          Use this workspace in AI answers
        </button>
      </div>
    );
  }
  if (notice.kind === 'semantic-off') {
    return (
      <div className="db-ai-ask-notice">
        <p>
          Answers draw on notes found by meaning, and search by meaning is off, so they come from
          the AI alone.
        </p>
        <button type="button" onClick={notice.onAllow}>
          Turn on search by meaning
        </button>
      </div>
    );
  }
  return (
    <div className="db-ai-ask-notice">
      <p>{notice.message}</p>
      {notice.onOpenSettings && (
        <button type="button" onClick={notice.onOpenSettings}>
          Open Search settings
        </button>
      )}
    </div>
  );
}

/**
 * Ask: a chat with the person's AI, drawing on their notes where they bear on
 * it and citing the notes it used. Lives beside the editor and as a page; the
 * session it shows belongs to the shell, so opening a cited note keeps the
 * conversation, and each answer is saved to the chat's file as it settles.
 */
export function AiAskPanel({
  sessionHolder,
  access,
  ai,
  findPassages,
  notice,
  coverage,
  chats,
  chatList = 'toggle',
  onOpenNote,
  onSaveNote,
  onClose,
  inEditor = true,
  facts,
  save,
  actions,
  tools,
  changeTarget,
  onOpenPath,
  onChangeAccepted,
}: AiAskPanelProps) {
  const session = useMemo(
    () => (sessionHolder.current ??= createWorkspaceAskSession()),
    [sessionHolder],
  );
  const status = access?.status;
  const ready = status?.kind === 'ready' ? status : null;
  const remote = !!ready && aiRunsRemotely(ready);
  const blocker = access ? askBlocker(status ?? null) : null;
  const note = inEditor ? access?.note : null;
  const identity = JSON.stringify([
    access?.workspaceId,
    ready?.provider.mode,
    ready?.provider.name,
    ready?.model?.id,
    remote,
    note?.path,
  ]);
  const [choice, setChoice] = useState(session.choice);
  const scope: AskScope =
    choice?.scope === 'chat' || choice?.identity === identity
      ? choice.scope
      : note && access?.allowed && !remote
        ? 'note'
        : 'chat';
  const scopeKey = JSON.stringify([identity, scope]);
  const policy =
    access && ready?.model
      ? {
          key: scopeKey,
          workspaceId: access.workspaceId,
          scope,
          model: ready.model.id,
          current: access.current,
          ...(note ? { getNote: note.snapshot } : {}),
        }
      : undefined;
  const visibleNotice = !access
    ? notice
    : !blocker && (scope === 'workspace' || (scope === 'note' && !access.allowed))
      ? notice
      : null;
  const blocked =
    !!blocker || !!(access && (visibleNotice || (scope !== 'chat' && !access.allowed)));
  const provider = ready?.provider.name.replace(/gezel/gi, '').trim() || 'Connected app';
  // Before any question can be asked, and again whenever the shell's AI changes.
  session.configure({
    ai,
    findPassages,
    ...(policy ? { policy } : {}),
    ...(facts ? { facts } : {}),
    ...(save ? { save } : {}),
    ...(tools ? { tools } : {}),
  });
  const { turns, generation, chat } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [showChats, setShowChats] = useState(false);
  const [draft, setDraftState] = useState(session.draft);
  const setDraft = (value: string) => {
    session.draft = value;
    setDraftState(value);
  };
  const inputId = useId();
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const last = turns[turns.length - 1];
  const running = last?.status === 'searching' || last?.status === 'answering';
  const lastAnswer = last?.answer.length ?? 0;

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [turns.length, lastAnswer]);
  useEffect(() => {
    if (!blocked) inputRef.current?.focus();
  }, [blocked]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (running || blocked || !draft.trim() || (access && !access.current())) return;
    const question = draft;
    setDraft('');
    setShowChats(false);
    void session.ask(question);
  };
  const newChat = () => {
    session.clear();
    setDraft('');
    setChoice(undefined);
    session.choice = undefined;
    resetAskProposals(session);
    setShowChats(false);
    inputRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  };

  const panel = (
    <aside className="db-ai-review-panel db-ai-ask-panel" aria-label="Ask">
      <div className="db-ai-review-header">
        <div>
          <h2>Ask</h2>
        </div>
        {chats && (
          <button
            type="button"
            className={`db-ai-ask-chats-toggle${chatList === 'beside' ? ' db-ai-ask-chats-toggle--narrow' : ''}`}
            aria-expanded={showChats}
            onClick={() => setShowChats((shown) => !shown)}
          >
            <ChatsIcon />
            Chats
          </button>
        )}
        {turns.length > 0 && (
          <button type="button" className="db-ai-ask-new" onClick={newChat}>
            New chat
          </button>
        )}
        <button
          type="button"
          className="db-close-button db-ai-review-close"
          onClick={onClose}
          aria-label="Close Ask"
        >
          <CloseIcon />
        </button>
      </div>

      {chats && showChats && (
        <div className="db-ai-ask-chats-overlay">
          <AskChatList
            chats={chats}
            activePath={chat?.workspaceId === chats.workspaceId ? chat.path : null}
            onNew={newChat}
            onPicked={() => setShowChats(false)}
          />
        </div>
      )}

      {access && !showChats && (
        <div className="db-ask-access">
          {blocker ? (
            <p role="status">{blocker}</p>
          ) : (
            <>
              <label>
                Use
                <select
                  aria-label="Ask sources"
                  value={scope}
                  disabled={running}
                  onChange={(event) => {
                    const next = { identity, scope: event.currentTarget.value as AskScope };
                    session.choice = next;
                    setChoice(next);
                  }}
                >
                  <option value="chat">Chat only</option>
                  {note && <option value="note">Only {note.path}</option>}
                  {access.workspaceId && (
                    <option value="workspace">Workspace · {access.workspaceName}</option>
                  )}
                </select>
              </label>
              <p>
                {remote
                  ? 'Remote AI · ' + provider
                  : ready?.provider.mode === 'installed'
                    ? 'Local AI · Connected app'
                    : 'Local AI · Built in'}{' '}
                · {ready?.model?.label.replace(/gezel/gi, 'AI')}
                {remote && ' · Messages and selected material leave this device.'}
              </p>
              <p>
                {chat
                  ? 'Saved in ' +
                    (chat.workspaceId === access.workspaceId ? '' : 'another workspace / ') +
                    chat.path
                  : access.chatFolder
                    ? 'Chats save to ' + access.workspaceName + ' / ' + access.chatFolder
                    : 'Temporary chat on this device'}
              </p>
            </>
          )}
          {!blocker &&
            scope === 'chat' &&
            chat &&
            chat.workspaceId === access.workspaceId &&
            turns.length > 0 &&
            turns.every((t) => t.scopeKey === undefined) && (
              <button type="button" onClick={() => session.includeSavedMessages()}>
                Include saved messages in this chat
              </button>
            )}
          {(blocker || last?.status === 'error') && (
            <button type="button" onClick={access.openSettings}>
              Open AI settings
            </button>
          )}
          {blocker && access.newDocument && (
            <button type="button" onClick={access.newDocument}>
              Start a document
            </button>
          )}
          {visibleNotice && <NoticeBlock notice={visibleNotice} />}
        </div>
      )}
      {!access && notice && <NoticeBlock notice={notice} />}
      <div className="db-ai-ask-turns" aria-label="Conversation" hidden={chats && showChats}>
        {access && !blocker && (
          <div className="db-ai-ask-empty">
            {!visibleNotice && (
              <p>
                {scope === 'chat'
                  ? 'Only messages in this chat. No files or search.'
                  : scope === 'note'
                    ? 'Only this note and your messages. Other files stay out.'
                    : tools
                      ? 'AI can search notes and read tasks in this workspace.'
                      : 'AI can use relevant passages, task dates and enabled knowledge sources.'}
                {scope !== 'chat' && tools
                  ? ' Review proposed changes before saving.'
                  : ' You can save the answer as a note.'}
              </p>
            )}
            {scope === 'workspace' && coverage && !visibleNotice && <p>{coverage}</p>}
            {last && last.scopeKey !== scopeKey && (
              <p>Earlier messages from other sources won’t be sent.</p>
            )}
          </div>
        )}
        {!access && turns.length === 0 && (
          <div className="db-ai-ask-empty">
            <p>
              {tools && !notice
                ? 'Chat with your AI. It can search and read the notes in this workspace, and propose changes for you to accept. Answers cite the notes they used; select a number to open that note.'
                : 'Chat with your AI. When your notes help, answers cite them; select a number to open that note.'}
            </p>
            {coverage && !notice && <p>{coverage}</p>}
          </div>
        )}
        {turns.map((turn) => (
          <section key={turn.id} className="db-ai-ask-turn" aria-label={turn.question}>
            <p className="db-ai-ask-question">{turn.question}</p>
            {turn.status === 'searching' && (
              <p className="db-ai-progress" role="status">
                <span className="db-ai-spinner" aria-hidden="true" />
                Searching your notes…
              </p>
            )}
            {turn.steps && <AskActivity steps={turn.steps} running={turn.status === 'answering'} />}
            {turn.status === 'answering' && !turn.answer && generation && (
              <AiGenerationStatus state={generation} characters={0} />
            )}
            {turn.answer && <Answer turn={turn} onOpenNote={onOpenNote} />}
            {turn.historyTrimmed ? (
              <p className="db-ai-note">
                This chat is longer than the model can read at once, so its earliest messages were
                left out of this answer.
              </p>
            ) : null}
            {turn.status === 'stopped' && (
              <p className="db-ai-note" role="status">
                Stopped.
              </p>
            )}
            {turn.status === 'error' && (
              <>
                <p className="db-ai-error" role="alert">
                  {turn.error ?? 'The question could not be answered.'}
                </p>
                <div className="db-ai-ask-actions">
                  <button
                    type="button"
                    disabled={running || !!draft.trim()}
                    onClick={() => {
                      setDraft(turn.question);
                      session.dismissFailure(turn.id);
                      inputRef.current?.focus();
                    }}
                  >
                    Edit and retry
                  </button>
                  <button type="button" onClick={() => session.dismissFailure(turn.id)}>
                    Discard request
                  </button>
                </div>
              </>
            )}
            {turn.truncated && (
              <p className="db-ai-note">The answer reached the model's length limit.</p>
            )}
            {turn.stepLimit ? (
              <p className="db-ai-note" role="status">
                It stopped after as many steps as one answer may take. Ask it to carry on.
              </p>
            ) : turn.status === 'done' && turn.steps && !turn.answer ? (
              // A small model sometimes ends a turn without a word after its last step.
              <p className="db-ai-note" role="status">
                It finished without an answer. What it did is listed above; ask again to hear more.
              </p>
            ) : null}
            {/* Only sources that were used: a chat turn with none needs no pill. */}
            {turn.knowledge?.outcome === 'used' && (
              <AiKnowledgeIndicator
                knowledge={turn.knowledge}
                onOpenNote={(reference) => {
                  const evidence =
                    turn.knowledge?.outcome === 'used' ? turn.knowledge.evidence : [];
                  const passage = evidence.find(
                    (entry) =>
                      entry.uri !== undefined &&
                      parseWorkspacePassageUri(entry.uri)?.path === reference.path,
                  );
                  onOpenNote(reference, passage?.text ?? '');
                }}
              />
            )}
            {turn.status === 'done' && !turn.steps?.some((step) => step.kind === 'staged') && (
              <>
                <AiFactsIndicator check={turn.facts} />
                {turn.answer && (
                  <TurnActions session={session} turn={turn} onSaveNote={onSaveNote} />
                )}
              </>
            )}
            {/* What the turn proposed stays reviewable however it ended. */}
            {turn.steps && turn.status !== 'answering' && turn.status !== 'error' && (
              <TurnChanges
                review={{ ai, turn }}
                changes={session.changes}
                turnId={turn.id}
                target={changeTarget}
                {...(onOpenPath ? { onOpen: onOpenPath } : {})}
                {...(onChangeAccepted ? { onAccepted: onChangeAccepted } : {})}
              />
            )}
            {/* A turn with tools proposes for itself; only a plain chat answer is asked afterwards. */}
            {turn.status === 'done' &&
              turn.answer &&
              actions &&
              !turn.steps &&
              (!access || turn.workspaceId === access.workspaceId) && (
                <TurnProposalsBlock
                  canSuggest={!access || (!blocked && turn.scopeKey === scopeKey)}
                  turn={turn}
                  session={session}
                  ai={ai}
                  facts={!access || scope === 'workspace' ? facts : undefined}
                  actions={actions}
                />
              )}
          </section>
        ))}
        <div ref={endRef} />
      </div>

      <form className="db-ai-ask-form" onSubmit={submit}>
        <label htmlFor={inputId} className="db-visually-hidden">
          Message
        </label>
        <textarea
          id={inputId}
          ref={inputRef}
          rows={2}
          value={draft}
          maxLength={ASK_QUESTION_CHARACTERS}
          disabled={blocked}
          placeholder={
            blocked
              ? 'Choose an available option above'
              : scope === 'note'
                ? 'What should we make from this note?'
                : 'What would you like to get done?'
          }
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        {running ? (
          <div className="db-ai-ask-running">
            <span className="db-ai-ask-chip" role="status">
              <span className="db-ai-spinner" aria-hidden="true" />
              {last?.status === 'searching' ? 'Searching…' : 'Answering…'}
            </span>
            <button type="button" onClick={() => session.stop()}>
              Stop
            </button>
          </div>
        ) : (
          <button type="submit" disabled={blocked || !draft.trim()}>
            Ask
          </button>
        )}
      </form>
    </aside>
  );
  return inEditor ? <EditorAnswerInsert>{panel}</EditorAnswerInsert> : panel;
}
