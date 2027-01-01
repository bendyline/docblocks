/**
 * The voice note page: one big button to record, pause and resume, Done and
 * Discard, and the time and level so it is clear the microphone is
 * listening. Done makes a note in the Unfiled drawer and opens it.
 *
 * The recording belongs to the app (`voice-note-session.ts`), so leaving
 * this page keeps it going and coming back shows it again.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { VoiceNoteDraft } from '@bendyline/docblocks/voice-notes';
import { PageFrame } from '../Home/PageFrame.js';
import type { ShellPageContext } from '../Home/page-context.js';
import { VoiceNoteIcon } from '../icons.js';
import {
  loadVoiceNoteChimes,
  loadVoiceNoteMicrophone,
  saveVoiceNoteChimes,
  saveVoiceNoteMicrophone,
} from '../preferences/voice-notes.js';
import {
  discardUnsavedVoiceNote,
  discardVoiceNote,
  dismissVoiceNoteError,
  finishVoiceNote,
  listUnsavedVoiceNotes,
  saveUnsavedVoiceNote,
  startVoiceNote,
  toggleVoiceNote,
} from './voice-note-session.js';
import {
  formatRecordingTime,
  isSilent,
  useVoiceNoteSnapshot,
  type VoiceNoteSnapshot,
} from './voice-note-store.js';
import { canRecordVoiceNotes } from './web-voice-recorder.js';

/** Past this, Discard asks first. */
const CONFIRM_DISCARD_MS = 5_000;

function statusText(state: VoiceNoteSnapshot): string {
  switch (state.phase) {
    case 'idle':
      return 'Press Record and start talking.';
    case 'starting':
      return 'Opening the microphone…';
    case 'recording':
      return isSilent(state)
        ? 'Recording, but no sound is reaching the microphone. Check it is on and not muted.'
        : 'Recording';
    case 'paused':
      if (state.pausedBy === 'media-key') return 'Paused from your headphones or keyboard';
      if (state.pausedBy === 'interruption') {
        return 'Paused: the microphone was needed elsewhere. Press Resume to go on.';
      }
      return 'Paused';
    case 'ended':
      if (state.error) return state.error;
      switch (state.endedBy) {
        case 'microphone-lost':
          return 'The microphone stopped. Press Done to keep what was recorded.';
        case 'too-long':
          return 'This note is as long as a note can be. Press Done to keep it.';
        case 'storage-full':
          return 'This device has no room for more. Press Done to keep what was recorded.';
        default:
          return 'Recording stopped. Press Done to keep what was recorded.';
      }
    case 'saving':
      return 'Saving your note…';
  }
}

function useMicrophones(enabled: boolean): MediaDeviceInfo[] {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (!enabled || !media?.enumerateDevices) return;
    let live = true;
    const read = () =>
      void media.enumerateDevices().then(
        (all) => {
          // Labels arrive once the microphone has been allowed; without them a list says nothing.
          if (live)
            setDevices(all.filter((device) => device.kind === 'audioinput' && device.label));
        },
        () => undefined,
      );
    read();
    media.addEventListener?.('devicechange', read);
    return () => {
      live = false;
      media.removeEventListener?.('devicechange', read);
    };
  }, [enabled]);
  return devices;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName))
  );
}

function UnsavedDrafts({ context }: { context: ShellPageContext }) {
  const [drafts, setDrafts] = useState<VoiceNoteDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const save = context.voiceNotes?.save;
  const askFirst = context.voiceNotes?.confirm;
  const confirmDiscard = () =>
    askFirst ? askFirst('Discard this recording? It cannot be recovered.') : Promise.resolve(true);
  const refresh = useCallback(() => {
    void listUnsavedVoiceNotes().then(setDrafts);
  }, []);
  useEffect(refresh, [refresh]);
  if (drafts.length === 0 || !save) return null;
  const draft = drafts[0]!;
  const when = new Date(draft.startedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <div className="db-voice-unsaved" role="region" aria-label="Unsaved recording">
      <p>
        A recording from {when} ({formatRecordingTime(draft.durationMs)}) was never saved.
        {drafts.length > 1
          ? ` ${drafts.length - 1} more ${drafts.length === 2 ? 'waits' : 'wait'} after it.`
          : ''}
      </p>
      <div className="db-voice-unsaved-actions">
        <button
          type="button"
          className="db-page-primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void saveUnsavedVoiceNote(draft.id, save)
              .catch(() => null)
              .finally(() => {
                setBusy(false);
                refresh();
              });
          }}
        >
          Save it as a note
        </button>
        <button
          type="button"
          className="db-page-link db-page-link--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void confirmDiscard()
              .then((sure) => (sure ? discardUnsavedVoiceNote(draft.id) : undefined))
              .catch(() => undefined)
              .finally(() => {
                setBusy(false);
                refresh();
              });
          }}
        >
          Discard it
        </button>
      </div>
    </div>
  );
}

export function VoiceNotePage({ context }: { context: ShellPageContext }) {
  const state = useVoiceNoteSnapshot();
  const voiceNotes = context.voiceNotes;
  const recordable = voiceNotes !== undefined && canRecordVoiceNotes();
  const [chimes, setChimes] = useState(loadVoiceNoteChimes);
  const [microphone, setMicrophone] = useState(loadVoiceNoteMicrophone);
  const microphones = useMicrophones(recordable && state.phase !== 'starting');
  const micId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { phase } = state;
  const capturing = phase === 'recording' || phase === 'paused';
  const savable = capturing || phase === 'ended';
  const otherWorkspace = state.workspaceId !== null && state.workspaceId !== context.workspaceId;

  const record = useCallback(() => {
    if (!recordable) return;
    if (phase === 'idle') {
      void startVoiceNote({ workspaceId: context.workspaceId, deviceId: microphone, chimes });
    } else {
      toggleVoiceNote();
    }
  }, [recordable, phase, context.workspaceId, microphone, chimes]);

  const done = useCallback(() => {
    if (!voiceNotes) return;
    void finishVoiceNote(voiceNotes.save);
  }, [voiceNotes]);

  const discard = useCallback(async () => {
    if (
      state.elapsedMs > CONFIRM_DISCARD_MS &&
      voiceNotes &&
      !(await voiceNotes.confirm('Discard this recording? It cannot be recovered.'))
    ) {
      return;
    }
    await discardVoiceNote();
  }, [state.elapsedMs, voiceNotes]);

  // Space pauses and resumes, as on any recorder, unless focus is in a control.
  useEffect(() => {
    if (!recordable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== ' ' || event.repeat || isTypingTarget(event.target)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (phase !== 'recording' && phase !== 'paused') return;
      event.preventDefault();
      toggleVoiceNote();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [recordable, phase]);

  useEffect(() => {
    buttonRef.current?.focus({ preventScroll: true });
  }, []);

  const buttonLabel =
    phase === 'recording'
      ? 'Pause'
      : phase === 'paused'
        ? 'Resume'
        : phase === 'starting'
          ? 'Starting…'
          : 'Record';

  return (
    <PageFrame
      title="Voice note"
      subtitle={
        voiceNotes?.transcription === 'ready'
          ? 'Talk, then Done. Your note lands in Unfiled, ready to transcribe.'
          : 'Talk, then Done. Your note lands in Unfiled.'
      }
      singlePane={context.singlePane}
      onShowFiles={context.onShowFiles}
    >
      {!recordable ? (
        <p className="db-page-empty">
          {voiceNotes
            ? 'This browser can’t record audio.'
            : 'Recording isn’t available here. Voice notes need a workspace that keeps an index, and a microphone.'}
        </p>
      ) : (
        <div className="db-voice-recorder" data-phase={phase}>
          {phase === 'idle' && <UnsavedDrafts context={context} />}
          {otherWorkspace && (
            <p className="db-narration-note">
              This recording was started in another workspace. Done saves it in this one.
            </p>
          )}
          <button
            ref={buttonRef}
            type="button"
            className="db-voice-record-button"
            aria-label={
              phase === 'recording'
                ? 'Pause recording'
                : phase === 'paused'
                  ? 'Resume recording'
                  : 'Start recording'
            }
            aria-pressed={capturing ? phase === 'recording' : undefined}
            disabled={phase === 'starting' || phase === 'saving' || phase === 'ended'}
            onClick={record}
          >
            <span className="db-voice-record-glyph" aria-hidden="true">
              {phase === 'recording' ? (
                <span className="db-voice-pause-glyph" />
              ) : (
                <VoiceNoteIcon />
              )}
            </span>
            <span className="db-voice-record-label">{buttonLabel}</span>
          </button>
          <div className="db-voice-time" aria-hidden={phase === 'idle' || undefined}>
            <span className="db-voice-clock">{formatRecordingTime(state.elapsedMs)}</span>
            <span className="db-voice-meter" aria-hidden="true">
              {state.levels.map((level, index) => (
                <span
                  key={index}
                  className="db-voice-meter-bar"
                  style={{ transform: `scaleY(${Math.max(0.08, level)})` }}
                />
              ))}
            </span>
          </div>
          <p
            className="db-voice-status"
            role={state.error && phase === 'idle' ? 'alert' : 'status'}
          >
            {phase === 'idle' && state.error ? state.error : statusText(state)}
          </p>
          {phase === 'idle' && state.error && (
            <button type="button" className="db-page-link" onClick={dismissVoiceNoteError}>
              Dismiss
            </button>
          )}
          <div className="db-voice-actions">
            <button type="button" className="db-page-primary" disabled={!savable} onClick={done}>
              Done
            </button>
            <button
              type="button"
              className="db-page-link db-page-link--danger"
              disabled={!savable}
              onClick={() => void discard()}
            >
              Discard this recording
            </button>
          </div>
          <div className="db-voice-settings">
            {microphones.length > 1 && (
              <label htmlFor={micId} className="db-voice-setting">
                <span>Microphone</span>
                <select
                  id={micId}
                  value={microphone ?? ''}
                  disabled={phase !== 'idle'}
                  onChange={(event) => {
                    const next = event.currentTarget.value || null;
                    setMicrophone(next);
                    saveVoiceNoteMicrophone(next);
                  }}
                >
                  <option value="">The system’s microphone</option>
                  {microphones.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="db-voice-setting db-voice-setting--check">
              <input
                type="checkbox"
                checked={chimes}
                disabled={phase !== 'idle'}
                onChange={(event) => {
                  setChimes(event.currentTarget.checked);
                  saveVoiceNoteChimes(event.currentTarget.checked);
                }}
              />
              <span>Chime when recording starts, pauses and stops</span>
            </label>
          </div>
          <p className="db-narration-note">
            {capturing
              ? 'Space pauses and resumes. You can leave this page; the recording keeps going.'
              : 'The recording is kept on this device as you speak, until you press Done.'}
          </p>
        </div>
      )}
    </PageFrame>
  );
}
