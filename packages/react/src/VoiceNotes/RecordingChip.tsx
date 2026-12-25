/**
 * A small "Recording 3:07" chip floating at the bottom of the window while a
 * voice note is open and its page is not showing, so a recording is never
 * forgotten and is one tap from Pause, Done or Discard. It floats rather than
 * sitting in the sidebar because on a phone the sidebar is a closed drawer.
 * Loaded with the shell, so it imports only the tiny snapshot store.
 */

import {
  formatRecordingTime,
  isVoiceNoteActive,
  useVoiceNoteSnapshot,
} from './voice-note-store.js';

export function RecordingChip({ hidden, onOpen }: { hidden: boolean; onOpen: () => void }) {
  const state = useVoiceNoteSnapshot();
  if (hidden || !isVoiceNoteActive(state)) return null;
  const word =
    state.phase === 'recording'
      ? 'Recording'
      : state.phase === 'paused'
        ? 'Paused'
        : state.phase === 'saving'
          ? 'Saving'
          : state.phase === 'starting'
            ? 'Starting'
            : 'Not saved';
  const time = formatRecordingTime(state.elapsedMs);
  return (
    <button
      type="button"
      className="db-recording-chip"
      data-phase={state.phase}
      onClick={onOpen}
      aria-label={`Voice note: ${word}, ${time}. Show the recorder.`}
      title="Show the recorder"
    >
      <span className="db-recording-chip-dot" aria-hidden="true" />
      <span className="db-recording-chip-word">{word}</span>
      <span className="db-recording-chip-time">{time}</span>
    </button>
  );
}
