/**
 * The parts of the document session the shell renders, as selectors for
 * `useDocumentSessionValue`.
 *
 * The session publishes a snapshot on every keystroke, with the document's
 * new text. The shell shows where the document is saved, which one is open,
 * and what went wrong, never the text itself, so it renders on those alone.
 * Rendering the whole shell per keystroke cost 2–3 ms of every key.
 */

import type { DocumentSessionSnapshot } from '@bendyline/docblocks/document';

/** Every snapshot field the shell reads. */
export type ShellSessionView = Pick<
  DocumentSessionSnapshot,
  'targetKey' | 'generation' | 'frozen' | 'status' | 'error' | 'conflict' | 'persistedRevision'
>;

export function selectShellSessionView(snapshot: DocumentSessionSnapshot): ShellSessionView {
  return {
    targetKey: snapshot.targetKey,
    generation: snapshot.generation,
    frozen: snapshot.frozen,
    status: snapshot.status,
    error: snapshot.error,
    conflict: snapshot.conflict,
    persistedRevision: snapshot.persistedRevision,
  };
}

export function sameShellSessionView(a: ShellSessionView, b: ShellSessionView): boolean {
  return (
    a.targetKey === b.targetKey &&
    a.generation === b.generation &&
    a.frozen === b.frozen &&
    a.status === b.status &&
    a.error === b.error &&
    a.conflict === b.conflict &&
    a.persistedRevision === b.persistedRevision
  );
}

/** The document's frontmatter block, or '' when it has none: it changes far less often than the text. */
export function selectFrontmatterBlock(snapshot: DocumentSessionSnapshot): string {
  return /^---\r?\n[\s\S]*?\r?\n---/.exec(snapshot.content)?.[0] ?? '';
}

export function selectContent(snapshot: DocumentSessionSnapshot): string {
  return snapshot.content;
}

export function selectNothing(): null {
  return null;
}
