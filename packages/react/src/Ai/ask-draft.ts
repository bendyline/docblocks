import { normalizeDue } from '@bendyline/docblocks/properties';
import type { StagedChange } from './ask-changes.js';
import type { ProposedAction } from './chat-actions.js';

export type DraftRevision = (text: string, field?: 'due' | 'notes' | 'category' | 'title') => void;
export type Draft = StagedChange | ProposedAction;

export function editable(draft: Draft) {
  switch (draft.kind) {
    case 'edit':
      return draft.proposed;
    case 'create-note':
      return draft.markdown;
    case 'task':
    case 'create-task':
      return draft.title;
    case 'add-journal-entry':
    case 'journal':
      return draft.text;
    case 'move':
      return null;
  }
}

export function validDraft(draft: Draft) {
  if (
    (draft.kind === 'task' || draft.kind === 'create-task') &&
    draft.due &&
    !normalizeDue(draft.due)
  )
    return false;
  if (draft.kind === 'create-note' && !draft.title.trim()) return false;
  const text = editable(draft);
  return text === null || (!!text.trim() && (draft.kind !== 'edit' || text !== draft.base));
}
