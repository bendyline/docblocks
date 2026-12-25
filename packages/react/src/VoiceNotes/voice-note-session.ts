/**
 * The one voice note recording the app can hold at a time.
 *
 * It outlives the page that started it: leaving the page keeps recording,
 * and the sidebar's chip leads back. Every few seconds the encoded audio is
 * kept on this device (`@bendyline/docblocks/voice-notes` drafts), so a crash
 * or a reload loses seconds, and the next visit offers what was kept.
 * Nothing reaches the workspace until Done.
 *
 * The screen is kept awake while a note is open, chimes say what happened
 * for someone not looking, and media keys (a headset's play/pause, where the
 * platform routes them to the page) pause and resume.
 */

import {
  VoiceNoteDraftError,
  createVoiceNoteDraftStore,
  type VoiceNoteDraft,
  type VoiceNoteDraftStore,
} from '@bendyline/docblocks/voice-notes';
import { holdScreenWakeLock } from '../hooks/screen-wake-lock.js';
import { SILENT_METER, pushMeterLevel } from '../Speech/dictation-meter.js';
import { playChime, type ChimeKind } from './chimes.js';
import {
  IDLE_VOICE_NOTE,
  getVoiceNoteSnapshot,
  publishVoiceNote,
  type VoiceNoteEndCause,
  type VoiceNotePauseCause,
  type VoiceNoteSnapshot,
} from './voice-note-store.js';
import {
  openWebVoiceRecorder,
  type VoiceRecorder,
  type VoiceRecorderEvents,
} from './web-voice-recorder.js';

/** The longest note; recording ends there and the note can still be saved. */
export const MAX_VOICE_NOTE_MS = 4 * 60 * 60 * 1000;
const TICK_MS = 200;

/** A recording ready to be written into the workspace. */
export interface FinishedVoiceNote {
  readonly data: Uint8Array;
  readonly mimeType: string;
  /** With its dot. */
  readonly extension: string;
  readonly startedAt: Date;
  readonly durationMs: number;
  /** The workspace it was meant for. */
  readonly workspaceId: string;
}

/** Write a finished note; resolves its path, or null when it could not be saved. */
export type SaveVoiceNote = (note: FinishedVoiceNote) => Promise<string | null>;

export type VoiceRecorderOpener = (
  deviceId: string | null,
  events: VoiceRecorderEvents,
) => Promise<VoiceRecorder>;

export interface StartVoiceNoteOptions {
  readonly workspaceId: string;
  readonly deviceId: string | null;
  readonly chimes: boolean;
}

interface ActiveRecording {
  readonly id: string;
  readonly workspaceId: string;
  readonly startedAt: number;
  readonly chimes: boolean;
  recorder: VoiceRecorder | null;
  mimeType: string;
  extension: string;
  readonly chunks: Blob[];
  /** Appends to the draft, one at a time. */
  persisting: Promise<void>;
  /** False once keeping the draft failed: recording goes on without it. */
  keepingDraft: boolean;
  accumulatedMs: number;
  segmentStart: number | null;
  tick: ReturnType<typeof setInterval> | null;
  /** A pause, resume or finish is under way. */
  busy: boolean;
  release: () => void;
}

let drafts: VoiceNoteDraftStore | null = null;
let openRecorder: VoiceRecorderOpener = openWebVoiceRecorder;
let active: ActiveRecording | null = null;

function draftStore(): VoiceNoteDraftStore {
  drafts ??= createVoiceNoteDraftStore();
  return drafts;
}

/** Replace the draft store and recorder (tests); `null` restores the defaults. */
export function configureVoiceNoteSession(options: {
  readonly drafts?: VoiceNoteDraftStore | null;
  readonly openRecorder?: VoiceRecorderOpener | null;
}): void {
  if (options.drafts !== undefined) drafts = options.drafts;
  if (options.openRecorder !== undefined)
    openRecorder = options.openRecorder ?? openWebVoiceRecorder;
}

function update(patch: Partial<VoiceNoteSnapshot>): void {
  publishVoiceNote({ ...getVoiceNoteSnapshot(), ...patch });
}

function chime(recording: ActiveRecording | null, kind: ChimeKind): Promise<void> {
  return recording?.chimes ? playChime(kind) : Promise.resolve();
}

function elapsedOf(recording: ActiveRecording, now = Date.now()): number {
  return (
    recording.accumulatedMs + (recording.segmentStart === null ? 0 : now - recording.segmentStart)
  );
}

function stopTick(recording: ActiveRecording): void {
  if (recording.tick !== null) clearInterval(recording.tick);
  recording.tick = null;
}

/** Fold the running stretch into the total, so a pause stops the clock. */
function settleClock(recording: ActiveRecording): void {
  recording.accumulatedMs = elapsedOf(recording);
  recording.segmentStart = null;
  stopTick(recording);
}

function startTick(recording: ActiveRecording): void {
  stopTick(recording);
  recording.tick = setInterval(() => {
    if (active !== recording || !recording.recorder) return;
    const elapsedMs = elapsedOf(recording);
    const snapshot = getVoiceNoteSnapshot();
    update({
      elapsedMs,
      levels: pushMeterLevel(snapshot.levels, recording.recorder.level()),
    });
    if (elapsedMs >= MAX_VOICE_NOTE_MS) void endRecording('too-long');
  }, TICK_MS);
}

function keepChunk(recording: ActiveRecording, data: Blob): void {
  recording.chunks.push(data);
  const durationMs = elapsedOf(recording);
  recording.persisting = recording.persisting.then(async () => {
    if (!recording.keepingDraft) return;
    try {
      await draftStore().append(recording.id, new Uint8Array(await data.arrayBuffer()), durationMs);
    } catch (error: unknown) {
      if (error instanceof VoiceNoteDraftError && error.code === 'too-large') {
        recording.keepingDraft = false;
        if (active === recording) void endRecording('storage-full');
        return;
      }
      // The device would not keep it; the recording goes on in memory.
      recording.keepingDraft = false;
    }
  });
}

/** WebKit's audio session, so chimes play while the microphone is open. */
function holdRecordingAudioSession(): () => void {
  const session: unknown =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { audioSession?: unknown }).audioSession;
  if (!session || typeof session !== 'object' || !('type' in session)) return () => undefined;
  const audioSession = session as { type: string };
  const previous = audioSession.type;
  try {
    audioSession.type = 'play-and-record';
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      if (audioSession.type === 'play-and-record') audioSession.type = previous;
    } catch {
      // A WebKit that rejects the type keeps its own choice.
    }
  };
}

/** Media keys: play/pause on a headset or keyboard, where the platform routes them here. */
function holdMediaSession(): () => void {
  const session = typeof navigator === 'undefined' ? undefined : navigator.mediaSession;
  if (!session) return () => undefined;
  const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
    ['pause', () => pauseVoiceNote('media-key')],
    ['play', () => void resumeVoiceNote()],
    ['stop', () => pauseVoiceNote('media-key')],
  ];
  for (const [action, handler] of actions) {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // This platform does not offer that action.
    }
  }
  return () => {
    for (const [action] of actions) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // Never set.
      }
    }
    try {
      session.playbackState = 'none';
    } catch {
      // Read-only here.
    }
  };
}

function setPlaybackState(state: MediaSessionPlaybackState): void {
  try {
    if (typeof navigator !== 'undefined' && navigator.mediaSession) {
      navigator.mediaSession.playbackState = state;
    }
  } catch {
    // Read-only here.
  }
}

function finishWith(snapshot: VoiceNoteSnapshot): void {
  const recording = active;
  active = null;
  if (recording) {
    stopTick(recording);
    recording.release();
  }
  publishVoiceNote(snapshot);
}

/**
 * Open the microphone and start recording a note. Resolves once recording
 * has begun, or with the snapshot carrying the problem in plain words.
 */
export async function startVoiceNote(options: StartVoiceNoteOptions): Promise<void> {
  if (getVoiceNoteSnapshot().phase !== 'idle') return;
  const id = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(
    /[^\w-]/g,
    '',
  );
  const startedAt = Date.now();
  publishVoiceNote({
    ...IDLE_VOICE_NOTE,
    phase: 'starting',
    workspaceId: options.workspaceId,
    startedAt,
  });
  const recording: ActiveRecording = {
    id,
    workspaceId: options.workspaceId,
    startedAt,
    chimes: options.chimes,
    recorder: null,
    mimeType: '',
    extension: '',
    chunks: [],
    persisting: Promise.resolve(),
    keepingDraft: true,
    accumulatedMs: 0,
    segmentStart: null,
    tick: null,
    busy: true,
    release: () => undefined,
  };
  active = recording;
  try {
    recording.recorder = await openRecorder(options.deviceId, {
      onChunk: (data) => keepChunk(recording, data),
      onInterrupted: () => {
        if (active === recording) pauseVoiceNote('interruption');
      },
      onEnded: (cause) => {
        if (active === recording) void endRecording(cause);
      },
    });
  } catch (error: unknown) {
    active = null;
    publishVoiceNote({
      ...IDLE_VOICE_NOTE,
      error: error instanceof Error ? error.message : 'The microphone could not be started.',
    });
    void playChime('problem');
    return;
  }
  if (active !== recording) {
    // Discarded while the microphone was being opened.
    recording.recorder.cancel();
    return;
  }
  recording.mimeType = recording.recorder.format.mimeType;
  recording.extension = recording.recorder.format.extension;
  try {
    await draftStore().begin({
      id,
      workspaceId: options.workspaceId,
      startedAt,
      mimeType: recording.mimeType,
      extension: recording.extension,
    });
  } catch (error: unknown) {
    if (error instanceof VoiceNoteDraftError && error.code === 'too-many') {
      recording.recorder.cancel();
      active = null;
      publishVoiceNote({ ...IDLE_VOICE_NOTE, error: error.message });
      return;
    }
    // Storage is unavailable (private browsing, quota): record without the safety copy.
    recording.keepingDraft = false;
  }
  const releaseWakeLock = holdScreenWakeLock();
  const releaseAudioSession = holdRecordingAudioSession();
  const releaseMediaSession = holdMediaSession();
  recording.release = () => {
    releaseMediaSession();
    releaseAudioSession();
    releaseWakeLock();
  };
  await chime(recording, 'start');
  if (active !== recording) return;
  recording.recorder.start();
  recording.segmentStart = Date.now();
  recording.busy = false;
  startTick(recording);
  setPlaybackState('playing');
  update({ phase: 'recording', error: null, pausedBy: null });
}

/** Pause; the clock stops and nothing is recorded until Resume. */
export function pauseVoiceNote(cause: VoiceNotePauseCause = 'person'): void {
  const recording = active;
  if (!recording?.recorder || getVoiceNoteSnapshot().phase !== 'recording') return;
  recording.recorder.pause();
  settleClock(recording);
  setPlaybackState('paused');
  update({
    phase: 'paused',
    pausedBy: cause,
    elapsedMs: recording.accumulatedMs,
    levels: SILENT_METER,
  });
  void chime(recording, 'pause');
}

/** Resume a paused note, after its chime, so the chime is never recorded. */
export async function resumeVoiceNote(): Promise<void> {
  const recording = active;
  if (!recording?.recorder || recording.busy || getVoiceNoteSnapshot().phase !== 'paused') return;
  recording.busy = true;
  await chime(recording, 'resume');
  recording.busy = false;
  if (active !== recording || getVoiceNoteSnapshot().phase !== 'paused') return;
  recording.recorder.resume();
  recording.segmentStart = Date.now();
  startTick(recording);
  setPlaybackState('playing');
  update({ phase: 'recording', pausedBy: null, error: null });
}

/** Pause or resume, whichever applies: the big button and Space. */
export function toggleVoiceNote(): void {
  const phase = getVoiceNoteSnapshot().phase;
  if (phase === 'recording') pauseVoiceNote('person');
  else if (phase === 'paused') void resumeVoiceNote();
}

/** The recording stopped on its own; what was recorded can still be saved. */
async function endRecording(cause: VoiceNoteEndCause): Promise<void> {
  const recording = active;
  const phase = getVoiceNoteSnapshot().phase;
  if (!recording?.recorder || (phase !== 'recording' && phase !== 'paused')) return;
  settleClock(recording);
  const recorder = recording.recorder;
  recording.recorder = null;
  await recorder.finish();
  if (active !== recording) return;
  setPlaybackState('paused');
  update({
    phase: 'ended',
    endedBy: cause,
    elapsedMs: recording.accumulatedMs,
    levels: SILENT_METER,
  });
  void chime(recording, 'problem');
}

function assemble(chunks: readonly BlobPart[], type: string): Promise<ArrayBuffer> {
  return new Blob([...chunks], { type }).arrayBuffer();
}

/**
 * Stop and save the note through `save`. On success the kept copy is
 * forgotten and the session is idle again; on failure the recording stays,
 * so Done can be pressed again. Resolves the note's path, or null.
 */
export async function finishVoiceNote(save: SaveVoiceNote): Promise<string | null> {
  const recording = active;
  const phase = getVoiceNoteSnapshot().phase;
  if (!recording || recording.busy || !['recording', 'paused', 'ended'].includes(phase)) {
    return null;
  }
  recording.busy = true;
  try {
    if (recording.recorder) {
      settleClock(recording);
      const recorder = recording.recorder;
      recording.recorder = null;
      await recorder.finish();
    }
    update({ phase: 'saving', elapsedMs: recording.accumulatedMs, levels: SILENT_METER });
    await recording.persisting;
    const data = new Uint8Array(await assemble(recording.chunks, recording.mimeType));
    if (data.byteLength === 0) {
      await draftStore()
        .remove(recording.id)
        .catch(() => undefined);
      finishWith({ ...IDLE_VOICE_NOTE, error: 'Nothing was recorded.' });
      return null;
    }
    const path = await save({
      data,
      mimeType: recording.mimeType,
      extension: recording.extension,
      startedAt: new Date(recording.startedAt),
      durationMs: recording.accumulatedMs,
      workspaceId: recording.workspaceId,
    });
    if (active !== recording) return path;
    if (path === null) {
      update({ phase: 'ended', error: 'The note wasn’t saved. Press Done to try again.' });
      return null;
    }
    await draftStore()
      .remove(recording.id)
      .catch(() => undefined);
    void chime(recording, 'done');
    finishWith(IDLE_VOICE_NOTE);
    return path;
  } finally {
    recording.busy = false;
  }
}

/** Throw the recording away, and the copy kept on the device. */
export async function discardVoiceNote(): Promise<void> {
  const recording = active;
  if (!recording) {
    publishVoiceNote(IDLE_VOICE_NOTE);
    return;
  }
  active = null;
  recording.recorder?.cancel();
  recording.recorder = null;
  stopTick(recording);
  await recording.persisting.catch(() => undefined);
  await draftStore()
    .remove(recording.id)
    .catch(() => undefined);
  finishWith(IDLE_VOICE_NOTE);
}

/** Clear a problem shown while idle. */
export function dismissVoiceNoteError(): void {
  if (getVoiceNoteSnapshot().error) update({ error: null });
}

/** Recordings kept on this device from earlier that were never saved or discarded. */
export async function listUnsavedVoiceNotes(): Promise<VoiceNoteDraft[]> {
  try {
    const kept = await draftStore().list();
    return kept.filter((draft) => draft.id !== active?.id && draft.chunks > 0);
  } catch {
    return [];
  }
}

/** Save a recording kept from earlier; it is forgotten once saved. */
export async function saveUnsavedVoiceNote(
  id: string,
  save: SaveVoiceNote,
): Promise<string | null> {
  const kept = await draftStore().read(id);
  if (!kept) return null;
  const data = new Uint8Array(await assemble(kept.chunks as BlobPart[], kept.draft.mimeType));
  if (data.byteLength === 0) {
    await draftStore().remove(id);
    return null;
  }
  const path = await save({
    data,
    mimeType: kept.draft.mimeType,
    extension: kept.draft.extension,
    startedAt: new Date(kept.draft.startedAt),
    durationMs: kept.draft.durationMs,
    workspaceId: kept.draft.workspaceId,
  });
  if (path !== null) await draftStore().remove(id);
  return path;
}

export async function discardUnsavedVoiceNote(id: string): Promise<void> {
  await draftStore().remove(id);
}
