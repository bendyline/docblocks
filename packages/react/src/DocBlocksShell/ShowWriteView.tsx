import { useEffect } from 'react';
import { useEditorContext } from '@bendyline/squisq-editor-react';

export interface ShowWriteViewProps {
  /** Called once the editor shows a writing view (or already did). */
  onShown: () => void;
}

/**
 * Brings the open document back to Write from a Use view (Slideshow, Page,
 * Video, …). Something the author asked for that only Write shows, such as
 * the details row that "Add a due date or tags" opens, otherwise appeared
 * nowhere until they switched views themselves. Source also shows that row,
 * so it is left as it is.
 *
 * Renders nothing. It sits in the editor's toolbar slot only to reach the
 * editor context, which every view keeps mounted.
 */
export function ShowWriteView({ onShown }: ShowWriteViewProps) {
  const { activeView, setActiveView } = useEditorContext();
  useEffect(() => {
    if (activeView === 'preview') {
      setActiveView('wysiwyg');
      return;
    }
    onShown();
  }, [activeView, setActiveView, onShown]);
  return null;
}
