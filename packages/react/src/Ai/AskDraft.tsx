import { useEffect, useState } from 'react';
import type { AiFactCheck, DocBlocksHostAiAPI } from '@bendyline/docblocks/host';
import { asksForStory, factCheckRequest } from '@bendyline/docblocks-engine/ai/ai-knowledge';
import { AiFactsIndicator } from './AiKnowledgeIndicator.js';
import type { AskTurn } from '@bendyline/docblocks-engine/ai/workspace-ask';
import {
  editable,
  validDraft,
  type Draft,
  type DraftRevision,
} from '@bendyline/docblocks-engine/ai/ask-draft';

export interface DraftReview {
  ai: Pick<DocBlocksHostAiAPI, 'checkFacts'>;
  turn: AskTurn;
}

/** Check the proposed text itself. A result for earlier wording must never label a revised draft. */
function DraftFacts({ review, text }: { review: DraftReview; text: string }) {
  const { ai, turn } = review;
  const [checked, setChecked] = useState<{ text: string; check: AiFactCheck | null } | null>(null);
  useEffect(() => {
    const request = factCheckRequest(text, turn.knowledge, turn.question, true);
    if (!request || !ai.checkFacts) {
      setChecked({ text, check: null });
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const result = await ai.checkFacts?.(request);
        if (live) setChecked({ text, check: result?.ok ? result.value : null });
      } catch {
        if (live) setChecked({ text, check: null });
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ai, text, turn.knowledge, turn.question]);
  if (checked?.text !== text)
    return (
      <span className="db-ai-note" role="status">
        Checking draft…
      </span>
    );
  if (!checked.check)
    return (
      <span className="db-ai-note">
        Check the details yourself. Automatic checks are unavailable.
      </span>
    );
  return <AiFactsIndicator check={checked.check} />;
}

// Render lists and headings as text only. A proposal must never load a remote
// image, navigate, or run markup before it has even been accepted.
function NotePreview({ text }: { text: string }) {
  return (
    <div className="db-ask-draft-body" aria-label="Draft">
      {text.split(/\r?\n/u).map((line, index) => {
        const heading = /^#{1,6}\s+(.+)$/u.exec(line);
        const item = /^[-*+] (?:\[([ xX])\] )?(.+)$/u.exec(line);
        if (heading) return <strong key={index}>{heading[1]}</strong>;
        if (item)
          return (
            <div key={index} className="db-ask-draft-item">
              <span>{item[1] === undefined ? '•' : item[1] === ' ' ? '☐' : '☑'}</span>{' '}
              <span>{item[2]}</span>
            </div>
          );
        return <div key={index}>{line || <br />}</div>;
      })}
    </div>
  );
}

export function AskDraft({
  draft,
  review,
  revise,
}: {
  draft: Draft;
  review?: DraftReview;
  revise: DraftRevision;
}) {
  const [editing, setEditing] = useState(false);
  const text = editable(draft);
  if (text === null) return null;
  const task = draft.kind === 'task' || draft.kind === 'create-task';
  const journal = draft.kind === 'journal' || draft.kind === 'add-journal-entry';
  // A note's title is checked as the heading it is: "Day 1: Hot Drink Bar" names
  // the note, it states nothing, and its words stay labels in the body.
  const body = task
    ? [text, draft.due, draft.category, draft.notes].filter(Boolean).join('\n')
    : draft.kind === 'create-note'
      ? [`# ${draft.title}`, text].join('\n')
      : text;
  return (
    <div className="db-ai-proposal-preview">
      {draft.kind === 'create-note' && !editing && <NotePreview text={text} />}
      {draft.kind === 'create-note' && editing && (
        <label>
          Note title
          <input
            type="text"
            value={draft.title}
            maxLength={160}
            onChange={(event) => revise(event.currentTarget.value, 'title')}
          />
        </label>
      )}
      {(draft.kind !== 'create-note' || editing) && (
        <label>
          {task ? 'Task title' : journal ? 'Journal entry' : 'Draft'}
          {task || journal ? (
            <input
              type="text"
              value={text}
              maxLength={task ? 160 : 4000}
              onChange={(event) => revise(event.currentTarget.value)}
            />
          ) : (
            <textarea
              rows={Math.min(16, Math.max(4, text.split('\n').length + 1))}
              value={text}
              onChange={(event) => revise(event.currentTarget.value)}
            />
          )}
        </label>
      )}
      {draft.kind === 'create-note' && (
        <button type="button" onClick={() => setEditing((value) => !value)}>
          {editing ? 'Preview draft' : 'Edit draft'}
        </button>
      )}
      {task && (
        <>
          <label>
            Due (optional)
            <input
              type="text"
              value={draft.due ?? ''}
              placeholder="YYYY-MM-DD"
              onChange={(event) => revise(event.currentTarget.value, 'due')}
            />
          </label>
          <label>
            Category
            <input
              type="text"
              value={draft.category ?? ''}
              maxLength={64}
              onChange={(event) => revise(event.currentTarget.value, 'category')}
            />
          </label>
          <label>
            Notes
            <textarea
              rows={2}
              value={draft.notes ?? ''}
              maxLength={4000}
              onChange={(event) => revise(event.currentTarget.value, 'notes')}
            />
          </label>
        </>
      )}
      {!validDraft(draft) ? (
        <p role="status">
          {!text.trim() || (draft.kind === 'create-note' && !draft.title.trim())
            ? 'Enter text before saving.'
            : task
              ? 'Use a date like 2026-12-15 or leave it blank.'
              : 'No changes to save.'}
        </p>
      ) : (
        // A story's details are invented on purpose: nothing to check, nothing to say.
        review && !asksForStory(review.turn.question) && <DraftFacts review={review} text={body} />
      )}
    </div>
  );
}
