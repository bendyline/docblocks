/**
 * The changes one answer proposed, each as a card the person accepts or
 * discards. An edited note is one diff, however many edits the model made to
 * it. Nothing is written until Accept, and "Accept all" is the same click on
 * each card in turn.
 */
import { AskDraft, type DraftReview } from './AskDraft.js';
import { validDraft, type DraftRevision } from '@bendyline/docblocks-engine/ai/ask-draft';
import { useId, useMemo, useState, useSyncExternalStore } from 'react';

import {
  acceptStagedChange,
  lineChanges,
  type ChangeStore,
  type ChangeTarget,
  type EditChange,
  type StagedChange,
} from '@bendyline/docblocks-engine/ai/ask-changes';
import { diffRows, type DiffRow } from '@bendyline/docblocks-engine/ai/ask-diff';

/** Rows shown before a long diff is cut; the rest is counted. */
const DIFF_ROWS = 240;
/** A change that takes out this share of a note says so. */
const LARGE_REMOVAL = 0.3;

function Row({ row }: { row: DiffRow }) {
  if (row.kind === 'gap') {
    return (
      <div className="db-ai-diff-gap">
        {row.lines} unchanged {row.lines === 1 ? 'line' : 'lines'}
      </div>
    );
  }
  const sign = row.kind === 'removed' ? '−' : row.kind === 'added' ? '+' : ' ';
  const { text } = row;
  const mark = row.kind === 'context' ? undefined : row.mark;
  return (
    <div className="db-ai-diff-row" data-kind={row.kind}>
      <span className="db-ai-diff-sign" aria-hidden="true">
        {sign}
      </span>
      <span className="db-ai-diff-text">
        {row.kind !== 'context' && (
          <span className="db-visually-hidden">
            {row.kind === 'removed' ? 'Removed: ' : 'Added: '}
          </span>
        )}
        {mark ? (
          <>
            {text.slice(0, mark[0])}
            <mark>{text.slice(mark[0], mark[1])}</mark>
            {text.slice(mark[1])}
          </>
        ) : (
          text || ' '
        )}
      </span>
    </div>
  );
}

/** What a proposed edit takes out and puts in, with a little around it. */
export function InlineDiff({ base, proposed }: { base: string; proposed: string }) {
  const rows = useMemo(() => diffRows(base, proposed), [base, proposed]);
  if (!rows) {
    return (
      <p className="db-ai-note">
        This change is too large to compare line by line. Review the full draft below.
      </p>
    );
  }
  const shown = rows.slice(0, DIFF_ROWS);
  return (
    <div className="db-ai-diff" role="group" aria-label="Proposed changes">
      {shown.map((row, index) => (
        <Row key={index} row={row} />
      ))}
      {rows.length > shown.length && (
        <div className="db-ai-diff-gap">and {rows.length - shown.length} more lines of changes</div>
      )}
    </div>
  );
}

function describe(change: StagedChange): string {
  switch (change.kind) {
    case 'edit':
      return `Change “${change.title}”`;
    case 'create-note':
      return `New note “${change.title}” in ${change.folder ?? 'Unfiled'}`;
    case 'move':
      return `Move “${change.title}” to ${change.toFolder}`;
    case 'task':
      return `New task “${change.title}”${change.due ? `, due ${String(change.due)}` : ''}${
        change.category ? ` (${change.category})` : ''
      }`;
    case 'journal':
      return `Add to today’s journal: “${change.text}”`;
  }
}

function acceptLabel(change: StagedChange): string {
  switch (change.kind) {
    case 'edit':
      return 'Accept';
    case 'create-note':
      return 'Create';
    case 'move':
      return 'Move';
    case 'task':
    case 'journal':
      return 'Add';
  }
}

function settledNote(change: StagedChange): string {
  if (change.state === 'discarded') return 'Discarded.';
  if (change.state === 'conflict') {
    return 'This note has changed where the proposal changes it. Ask again to have it proposed afresh.';
  }
  if (change.state === 'failed') return 'Not done.';
  if (change.kind === 'edit') {
    return change.versionKept ? 'Changed. The earlier text is kept in Versions.' : 'Changed.';
  }
  return change.kind === 'move' ? 'Moved.' : change.kind === 'create-note' ? 'Created.' : 'Added.';
}

function EditSummary({ change }: { change: EditChange }) {
  const { added, removed } = lineChanges(change.base, change.proposed);
  const lines = change.base.split('\n').length;
  const large = removed >= 10 && removed / lines >= LARGE_REMOVAL;
  return (
    <>
      <p className="db-ai-change-count">
        <span data-kind="added">+{added}</span> <span data-kind="removed">−{removed}</span>
        <span className="db-visually-hidden">
          {added} {added === 1 ? 'line' : 'lines'} added, {removed} removed
        </span>
      </p>
      {large && (
        <p className="db-ai-note" role="note">
          This takes out {removed} of the note’s {lines} lines. Check that nothing you want is lost.
        </p>
      )}
      {change.state === 'pending' || change.state === 'applying' || change.state === 'failed' ? (
        <InlineDiff base={change.base} proposed={change.proposed} />
      ) : null}
    </>
  );
}

function Card({
  change,
  elsewhere,
  review,
  revise,
  onAccept,
  onDiscard,
  onOpen,
}: {
  change: StagedChange;
  review?: DraftReview;
  revise: DraftRevision;
  /** Proposed in a workspace that is not the open one. */
  elsewhere: boolean;
  onAccept: (() => void) | null;
  onDiscard: () => void;
  onOpen: ((path: string) => void) | null;
}) {
  const waiting = change.state === 'pending' || change.state === 'failed';
  // Several cards each have an Accept and a Discard: what they act on is read with them.
  const whatId = useId();
  return (
    <li
      className={`db-ai-proposal${change.kind === 'edit' ? ' db-ai-proposal--edit' : ''}`}
      data-state={change.state === 'discarded' ? 'skipped' : change.state}
    >
      <p id={whatId} className="db-ai-proposal-what">
        {describe(change)}
      </p>
      {change.kind === 'edit' && <EditSummary change={change} />}
      {change.kind === 'move' && change.mentions > 0 && waiting && (
        <p className="db-ai-note" role="note">
          {change.mentions === 1
            ? 'One other note mentions'
            : `${change.mentions} other notes mention`}{' '}
          it. Links to it are not updated by a move.
        </p>
      )}
      {waiting && <AskDraft draft={change} review={review} revise={revise} />}
      <div className="db-ai-proposal-actions">
        {waiting && (
          <>
            {change.state === 'failed' && <span className="db-ai-note">Not done.</span>}
            {elsewhere && (
              <span className="db-ai-note">
                Proposed in another workspace. Open that workspace to accept it.
              </span>
            )}
            {onAccept && (
              <button
                type="button"
                aria-describedby={whatId}
                disabled={!validDraft(change)}
                onClick={onAccept}
              >
                {change.state === 'failed' ? 'Try again' : acceptLabel(change)}
              </button>
            )}
            <button type="button" aria-describedby={whatId} onClick={onDiscard}>
              Discard
            </button>
          </>
        )}
        {change.state === 'applying' && (
          <span className="db-ai-note" role="status">
            <span className="db-ai-spinner" aria-hidden="true" />
            Working…
          </span>
        )}
        {!waiting && change.state !== 'applying' && (
          <>
            <span className="db-ai-note" role="status">
              {settledNote(change)}
            </span>
            {change.state === 'accepted' && change.resultPath && onOpen && !elsewhere && (
              <button type="button" onClick={() => onOpen(change.resultPath!)}>
                Open
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** The cards for the changes one turn proposed; nothing when it proposed none. */
export function TurnChanges({
  changes,
  review,
  turnId,
  target,
  onOpen,
  onAccepted,
}: {
  changes: ChangeStore;
  review?: DraftReview;
  turnId: number;
  /**
   * The open workspace and what writes to it. Absent: changes can be read and
   * discarded only. A change proposed in another workspace is never written
   * here.
   */
  target: ChangeTarget | undefined;
  onOpen?: (path: string) => void;
  /** Told after a change is written, to record it with the conversation. */
  onAccepted?: (change: StagedChange) => void;
}) {
  const snapshot = useSyncExternalStore(changes.subscribe, changes.getSnapshot);
  const [acceptingAll, setAcceptingAll] = useState(false);
  const mine = snapshot.changes.filter((change) => change.turnId === turnId);
  if (mine.length === 0) return null;

  const here = (change: StagedChange) =>
    target !== undefined && change.workspace === target.workspace;
  const accept = async (id: string) => {
    if (!target) return;
    const claimed = await acceptStagedChange(changes, id, target);
    if (!claimed) return;
    const settled = changes.getSnapshot().changes.find((change) => change.id === id);
    if (settled?.state === 'accepted') onAccepted?.(settled);
  };
  const pending = mine.filter((change) => change.state === 'pending' && here(change));
  const acceptAll = async () => {
    setAcceptingAll(true);
    // One at a time: a task may set up its folder, and journal lines keep their order.
    for (const change of pending) {
      // A later edit must get a new approval, even while earlier items are saving.
      if (changes.getSnapshot().changes.includes(change) && validDraft(change))
        await accept(change.id);
    }
    setAcceptingAll(false);
  };

  return (
    <div className="db-ai-proposals">
      <ul className="db-ai-proposal-list" aria-label="Proposed changes">
        {mine.map((change) => (
          <Card
            key={change.id}
            change={change}
            review={review}
            revise={(text, field) => changes.revise(change.id, text, field)}
            elsewhere={target !== undefined && !here(change)}
            onAccept={here(change) ? () => void accept(change.id) : null}
            onDiscard={() => changes.settle(change.id, { state: 'discarded' })}
            onOpen={onOpen ?? null}
          />
        ))}
      </ul>
      {pending.length > 1 && (
        <button
          type="button"
          disabled={acceptingAll || pending.some((change) => !validDraft(change))}
          onClick={() => void acceptAll()}
        >
          Accept all {pending.length}
        </button>
      )}
    </div>
  );
}
