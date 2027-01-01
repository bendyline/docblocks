import { useEffect, useRef } from 'react';
import { useEditorContext } from '@bendyline/squisq-editor-react';
import { retitleLinkedTitle, watchLinkedTitle } from './linked-title.js';

export interface LinkedTitleProps {
  /**
   * The person retitled a document that is still only its `# Title`, and the
   * caret has left the title: the file can take that name.
   */
  onRetitled: (title: string) => void;
  /**
   * The document was just renamed to this, and has reopened under it: its
   * title follows when the document is still only its title.
   */
  retitle?: string | null;
  /** `retitle` has been applied, or found not to apply. */
  onRetitleDone?: () => void;
}

/**
 * Keeps a document that is only its `# Title` and its file name in step (see
 * `linked-title.ts`): it watches Write view's editor and reports an edited
 * title once the caret leaves it, and retitles the document after a rename.
 *
 * Renders nothing. It sits in the editor's toolbar slot only to reach the
 * editor context.
 */
export function LinkedTitle({ onRetitled, retitle = null, onRetitleDone }: LinkedTitleProps) {
  const { activeView, tiptapEditor } = useEditorContext();
  const onRetitledRef = useRef(onRetitled);
  onRetitledRef.current = onRetitled;
  const onRetitleDoneRef = useRef(onRetitleDone);
  onRetitleDoneRef.current = onRetitleDone;

  useEffect(() => {
    if (activeView !== 'wysiwyg' || !tiptapEditor || tiptapEditor.isDestroyed) return;
    return watchLinkedTitle(tiptapEditor, (title) => {
      if (tiptapEditor.isEditable) onRetitledRef.current(title);
    });
  }, [activeView, tiptapEditor]);

  useEffect(() => {
    if (!retitle) return;
    // Source view edits the Markdown as written; the title stays as it is.
    if (activeView !== 'wysiwyg') {
      onRetitleDoneRef.current?.();
      return;
    }
    if (!tiptapEditor) return;
    // A frame later, as a new document's caret is placed (NewDocumentCaret):
    // the reopened editor has settled by then.
    const frame = requestAnimationFrame(() => {
      if (!tiptapEditor.isDestroyed && tiptapEditor.isEditable) {
        retitleLinkedTitle(tiptapEditor, retitle);
      }
      onRetitleDoneRef.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeView, tiptapEditor, retitle]);

  return null;
}
