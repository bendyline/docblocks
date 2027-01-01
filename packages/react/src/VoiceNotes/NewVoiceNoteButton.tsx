import type { ShellPageContext } from '../Home/page-context.js';
import { VoiceNoteIcon } from '../icons.js';

/** "Voice note" in a page's header: opens the recorder. */
export function NewVoiceNoteButton({ context }: { context: ShellPageContext }) {
  return (
    <button
      type="button"
      className="db-page-secondary db-voice-new"
      onClick={() => context.openRoute({ kind: 'voice-note' })}
      title="Record a voice note"
    >
      <span className="db-voice-new-icon" aria-hidden="true">
        <VoiceNoteIcon />
      </span>
      <span>Voice note</span>
    </button>
  );
}
