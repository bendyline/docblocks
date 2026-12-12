/**
 * linked-title — a document that is still only its `# Title` keeps that title
 * and its file name in step.
 *
 * A new document starts as `# Untitled` in `Untitled.md`. Until it holds
 * anything more than that heading (blank lines aside), the two are one
 * name: renaming the file retitles the heading, and editing the heading
 * renames the file. Once the document has a body, each is the person's own
 * and neither follows the other again.
 *
 * Both directions work in Write view's editor (see LinkedTitle), the name
 * reaching the title only once a rename has reopened the document: rewriting
 * the open session while the rename moved it raced the reopening editor, and
 * keys typed in that moment were lost.
 */

import type { NewDocumentEditor } from './placeNewDocumentCaret.js';

type EditorDocument = NewDocumentEditor['state']['doc'];

/**
 * The text of the document's `# Title` while the document is only that
 * heading and empty lines; null once it has anything else.
 */
export function linkedTitleText(doc: EditorDocument): string | null {
  const title = doc.firstChild;
  if (!title || title.type.name !== 'heading' || title.attrs.level !== 1) return null;
  for (let index = 1; index < doc.childCount; index += 1) {
    const node = doc.child(index);
    if (node.type.name !== 'paragraph' || node.content.size > 0) return null;
  }
  return title.textContent.trim();
}

/**
 * The file of a document that is still only its `# Title` was renamed: the
 * title takes `title`, the new name. A document with a body keeps its own.
 * Not an edit to undo: undoing it would part the title from the name it
 * follows. True when the title changed.
 */
export function retitleLinkedTitle(editor: NewDocumentEditor, title: string): boolean {
  const text = title.trim();
  const current = linkedTitleText(editor.state.doc);
  const heading = editor.state.doc.firstChild;
  if (current === null || !heading || !text || current === text) return false;
  // Inside the heading: its content starts one past the document start.
  const tr = editor.state.tr.insertText(text, 1, 1 + heading.content.size);
  editor.view.dispatch(tr.setMeta('addToHistory', false));
  return true;
}

/** Where the caret is: in the title, in a block after it, or neither (a whole-document selection). */
function caretPlace(editor: NewDocumentEditor): 'title' | 'body' | 'other' {
  const { $from } = editor.state.selection;
  if ($from.depth === 0) return 'other';
  if ($from.index(0) > 0) return 'body';
  const title = editor.state.doc.firstChild;
  return title?.type.name === 'heading' && title.attrs.level === 1 ? 'title' : 'other';
}

/** The first heading's text as it stands, linked or not. */
function titleAsItStands(editor: NewDocumentEditor): string {
  return editor.state.doc.firstChild?.textContent.trim() ?? '';
}

/**
 * Report a retitled document: the person edited the `# Title` of a document
 * that is still only that title, then moved the caret out of it (Enter at
 * its end, a click or an arrow below it). `onRetitled` gets the new title,
 * and the file can take that name.
 *
 * The caret leaving the title is the moment because renaming reopens the
 * document: on every keystroke it would interrupt the typing it follows.
 * Only a visit that changed the title counts, and only a move the person
 * made (the editor has focus). Passing through a title someone else wrote
 * renames nothing.
 *
 * Returns the function that stops watching.
 */
export function watchLinkedTitle(
  editor: NewDocumentEditor,
  onRetitled: (title: string) => void,
): () => void {
  let place = caretPlace(editor);
  /** The title as the caret came into it. */
  let entered = titleAsItStands(editor);

  const onTransaction = (): void => {
    const next = caretPlace(editor);
    // A whole-document selection is neither in the title nor out of it.
    if (next === 'other') return;
    const previous = place;
    place = next;
    if (next === 'title') {
      if (previous !== 'title') entered = titleAsItStands(editor);
      return;
    }
    if (previous !== 'title' || !editor.view.hasFocus()) return;
    const title = linkedTitleText(editor.state.doc);
    if (!title || title === entered) return;
    entered = title;
    onRetitled(title);
  };

  editor.on('transaction', onTransaction);
  return () => {
    editor.off('transaction', onTransaction);
  };
}
