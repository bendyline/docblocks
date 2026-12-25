/**
 * What Ask offers to do after a plain chat answer, and the confirmation for
 * each.
 *
 * "Suggest tasks and notes" asks the model for actions as structured data
 * (see `chat-actions.ts`). Each one is shown as a card; nothing is written
 * until the person chooses Do it. This is the path for a host or model that
 * cannot run a turn with tools. Where it can, the model proposes changes
 * during the answer, edits to existing notes included (`AskChanges.tsx`).
 *
 * Proposals belong to the conversation, not to this component; see
 * `ask-proposals.ts`.
 */

import { useState, useSyncExternalStore } from 'react';
import type { DocBlocksHostAiAPI } from '@bendyline/docblocks/host';

import { AskDraft, type DraftReview } from './AskDraft.js';
import { validDraft, type DraftRevision } from '@bendyline/docblocks-engine/ai/ask-draft';
import { ASK_FAILED, askProblem } from '@bendyline/docblocks-engine/ai/ask-access';
import { chatOnce, TRY_AGAIN } from '@bendyline/docblocks-engine/ai/chat-once';
import {
  actionsRequest,
  describeAction,
  parseProposedActions,
  type AppliedAction,
} from '@bendyline/docblocks-engine/ai/chat-actions';
import {
  proposalStoreFor,
  type AskActions,
  type ProposalEntry,
} from '@bendyline/docblocks-engine/ai/ask-proposals';
import { stripCitationMarkers } from '@bendyline/docblocks-engine/ai/knowledge-citations';
import type { AskTurn, WorkspaceAskSession } from '@bendyline/docblocks-engine/ai/workspace-ask';

function Card({
  entry,
  review,
  revise,
  onRun,
  onSkip,
  onOpen,
}: {
  entry: ProposalEntry;
  review: DraftReview;
  revise: DraftRevision;
  onRun: () => void;
  onSkip: () => void;
  onOpen: (() => void) | null;
}) {
  const { action } = entry;
  return (
    <li className="db-ai-proposal" data-state={entry.state}>
      <p className="db-ai-proposal-what">{describeAction(action)}</p>
      {(entry.state === 'offered' || entry.state === 'failed') && (
        <AskDraft draft={action} review={review} revise={revise} />
      )}
      <div className="db-ai-proposal-actions">
        {entry.state === 'offered' && (
          <>
            <button type="button" disabled={!validDraft(action)} onClick={onRun}>
              Do it
            </button>
            <button type="button" onClick={onSkip}>
              Skip
            </button>
          </>
        )}
        {entry.state === 'running' && (
          <span className="db-ai-note" role="status">
            <span className="db-ai-spinner" aria-hidden="true" />
            Working…
          </span>
        )}
        {entry.state === 'done' && (
          <>
            <span className="db-ai-note" role="status">
              Done.
            </span>
            {onOpen && (
              <button type="button" onClick={onOpen}>
                Open
              </button>
            )}
          </>
        )}
        {entry.state === 'skipped' && <span className="db-ai-note">Skipped.</span>}
        {entry.state === 'failed' && (
          <>
            <span className="db-ai-note">Not done.</span>
            <button type="button" disabled={!validDraft(action)} onClick={onRun}>
              Try again
            </button>
            <button type="button" onClick={onSkip}>
              Skip
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/** "Suggest tasks and notes" for one answer, and the cards it brings back. */
export function TurnProposalsBlock({
  canSuggest = true,
  turn,
  session,
  ai,
  facts,
  actions,
}: {
  turn: AskTurn;
  session: WorkspaceAskSession;
  canSuggest?: boolean;
  ai: Pick<DocBlocksHostAiAPI, 'chat' | 'checkFacts'>;
  facts: (() => string | null) | undefined;
  actions: AskActions;
}) {
  const store = proposalStoreFor(session);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [doingAll, setDoingAll] = useState(false);
  const proposals = snapshot.turns.get(turn.id) ?? null;

  const suggest = async () => {
    if (!canSuggest || store.getSnapshot().turns.get(turn.id)?.status === 'thinking') return;
    const controller = new AbortController();
    store.set(turn.id, { status: 'thinking', controller });
    const outcome = await chatOnce(
      ai,
      actionsRequest({
        question: turn.question,
        answer: stripCitationMarkers(turn.answer),
        facts: facts?.() ?? null,
      }),
      controller.signal,
    ).catch(() => null);
    const current = store.getSnapshot().turns.get(turn.id);
    if (current?.status !== 'thinking' || current.controller !== controller) return;
    if (!outcome) {
      store.set(turn.id, { status: 'error', message: ASK_FAILED });
      return;
    }
    if (outcome.kind === 'cancelled') {
      store.set(turn.id, null);
      return;
    }
    if (outcome.kind === 'error') {
      store.set(turn.id, { status: 'error', message: askProblem(outcome.error) });
      return;
    }
    const proposed = parseProposedActions(outcome.text);
    if (proposed.length === 0) {
      // An empty list is a real answer; text that held no list at all is a failed reply.
      store.set(
        turn.id,
        /"actions"\s*:\s*\[\s*\]/.test(outcome.text)
          ? { status: 'none' }
          : { status: 'error', message: `No suggestions came back. ${TRY_AGAIN}` },
      );
      return;
    }
    store.set(turn.id, {
      status: 'ready',
      entries: proposed.map((action) => ({ action, state: 'offered', path: null })),
    });
  };

  const run = async (index: number) => {
    // A card skipped, done or already started since it was shown does not run.
    const action = store.claim(turn.id, index);
    if (!action) return;
    let applied: AppliedAction | null = null;
    try {
      applied = await actions.run(action);
    } catch {
      applied = null;
    }
    store.updateEntry(turn.id, index, {
      state: applied ? 'done' : 'failed',
      path: applied?.path ?? null,
    });
  };

  if (!canSuggest && proposals?.status !== 'ready') return null;
  if (!proposals) {
    return (
      <div className="db-ai-proposals">
        <button type="button" onClick={() => void suggest()}>
          Suggest tasks and notes
        </button>
      </div>
    );
  }
  if (proposals.status === 'thinking') {
    return (
      <div className="db-ai-proposals">
        <span className="db-ai-ask-chip" role="status">
          <span className="db-ai-spinner" aria-hidden="true" />
          Looking for things to do…
        </span>
        <button type="button" onClick={() => proposals.controller.abort()}>
          Stop
        </button>
      </div>
    );
  }
  if (proposals.status === 'none' || proposals.status === 'error') {
    return (
      <div className="db-ai-proposals">
        <p className="db-ai-note" role="status">
          {proposals.status === 'none' ? 'Nothing to add from this answer.' : proposals.message}
        </p>
        <button type="button" onClick={() => void suggest()}>
          Ask again
        </button>
      </div>
    );
  }

  const offered = proposals.entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.state === 'offered');
  const doAll = async () => {
    setDoingAll(true);
    // One at a time: tasks set up a folder the first time, and journal lines
    // append in order. Each card is claimed as it comes up, so one skipped or
    // done by hand meanwhile is passed over.
    for (const { entry, index } of offered) {
      const latest = store.getSnapshot().turns.get(turn.id);
      if (latest?.status === 'ready' && latest.entries[index] === entry && validDraft(entry.action))
        await run(index);
    }
    setDoingAll(false);
  };

  return (
    <div className="db-ai-proposals">
      <ul className="db-ai-proposal-list" aria-label="Suggestions">
        {proposals.entries.map((entry, index) => (
          <Card
            key={index}
            entry={entry}
            review={{ ai, turn }}
            revise={(text, field) => {
              const action = entry.action;
              store.updateEntry(turn.id, index, {
                action:
                  action.kind === 'create-note'
                    ? field === 'title'
                      ? { ...action, title: text }
                      : { ...action, markdown: text }
                    : action.kind === 'create-task'
                      ? { ...action, [field ?? 'title']: text }
                      : { ...action, text },
              });
            }}
            onRun={() => void run(index)}
            onSkip={() => store.updateEntry(turn.id, index, { state: 'skipped' })}
            onOpen={entry.path ? () => actions.open(entry.path!) : null}
          />
        ))}
      </ul>
      {offered.length > 1 && (
        <button
          type="button"
          disabled={doingAll || offered.some(({ entry }) => !validDraft(entry.action))}
          onClick={() => void doAll()}
        >
          Do all {offered.length}
        </button>
      )}
    </div>
  );
}
