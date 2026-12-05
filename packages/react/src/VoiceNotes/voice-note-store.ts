/**
 * Where a voice note recording stands, as one snapshot anything can follow.
 *
 * The recording belongs to the app, not to the page that started it: leaving
 * the page keeps it going, and the sidebar's chip leads back. This module is
 * deliberately tiny because the shell loads it at launch; the recorder itself
 * (`voice-note-session.ts`) loads with the page.
 */

import { useSyncExternalStore } from 'react';
import { SILENT_METER } from '../Speech/dictation-meter.js';

export type VoiceNotePhase =
  /** Nothing is being recorded. */
  | 'idle'
  /** Asking for the microphone. */
  | 'starting'
  | 'recording'
  | 'paused'
  /** The recording stopped on its own (microphone lost, too long); it can still be saved. */
  | 'ended'
  /** Being saved as a note. */
  | 'saving';

/** Why a recording paused. */
export type VoiceNotePauseCause =
  | 'person'
  /** A headset or media key. */
  | 'media-key'
  /** The system took the microphone (a call, Siri, the app leaving the screen). */
  | 'interruption';

/** Why a recording ended before Done. */
export type VoiceNoteEndCause = 'microphone-lost' | 'too-long' | 'storage-full' | 'failed';

export interface VoiceNoteSnapshot {
  readonly phase: VoiceNotePhase;
  /** Audio recorded so far, pauses left out. */
  readonly elapsedMs: number;
  /** The rolling level meter, oldest first. */
  readonly levels: readonly number[];
  readonly pausedBy: VoiceNotePauseCause | null;
  readonly endedBy: VoiceNoteEndCause | null;
  /** A problem in plain words, for the page to show. */
  readonly error: string | null;
  /** The workspace the note is for. */
  readonly workspaceId: string | null;
  readonly startedAt: number | null;
}

export const IDLE_VOICE_NOTE: VoiceNoteSnapshot = Object.freeze({
  phase: 'idle',
  elapsedMs: 0,
  levels: SILENT_METER,
  pausedBy: null,
  endedBy: null,
  error: null,
  workspaceId: null,
  startedAt: null,
});

let snapshot: VoiceNoteSnapshot = IDLE_VOICE_NOTE;
const listeners = new Set<() => void>();

export function getVoiceNoteSnapshot(): VoiceNoteSnapshot {
  return snapshot;
}

export function subscribeVoiceNote(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Replace the snapshot. Only the recorder session calls this. */
export function publishVoiceNote(next: VoiceNoteSnapshot): void {
  if (next === snapshot) return;
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

/** A recording exists (in progress, paused, or waiting to be saved). */
export function isVoiceNoteActive(state: VoiceNoteSnapshot): boolean {
  return state.phase !== 'idle';
}

export function useVoiceNoteSnapshot(): VoiceNoteSnapshot {
  return useSyncExternalStore(subscribeVoiceNote, getVoiceNoteSnapshot, getVoiceNoteSnapshot);
}

/** `3:07`, or `1:02:07` past an hour. */
export function formatRecordingTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** A meter this flat for its whole window (about 2.4 s) has heard nothing. */
const SILENT_METER_LEVEL = 0.02;

/** Recording for a few seconds with nothing reaching the microphone. */
export function isSilent(state: VoiceNoteSnapshot): boolean {
  return (
    state.phase === 'recording' &&
    state.elapsedMs > 3_000 &&
    state.levels.every((level) => level < SILENT_METER_LEVEL)
  );
}
