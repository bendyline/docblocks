/**
 * Transcribe a voice note into its own document.
 *
 * The recording is decoded at the recognizer's 16 kHz, cut at quiet moments
 * into pieces of at most 29 seconds, and each piece is transcribed with word
 * timestamps, carrying the end of the text so far as the next piece's prompt.
 * The words go in after the narration line as paragraphs broken at long
 * pauses. Beside the recording go the transcript (`.transcript.json`, the
 * recognizer's own record) and the timings matched to the document
 * (`.timing.json`, which Squisq reads), so playback can start from any word.
 *
 * Jobs belong to the app, not to the strip that started them: switching
 * documents leaves one running, and coming back shows its progress. On a
 * phone the recognizer stops while the app is off screen, so a piece that
 * fails then is tried again once the app is back.
 */

import { useCallback, useSyncExternalStore } from 'react';
import {
  documentNarrationSrc,
  encodeVoiceNoteTranscript,
  insertAfterNarrationLine,
  timingPathFor,
  transcriptPathFor,
  type VoiceNoteTranscript,
  type VoiceNoteTranscriptSegment,
} from '@bendyline/docblocks/voice-notes';
import {
  SPEECH_INPUT_SAMPLE_RATE,
  encodeMonoPcm16Wav,
  type SpeechInputProvider,
  type SpeechInputTranscript,
} from '@bendyline/squisq-editor-react/speech';
import { narrationAsMarkdown } from '@bendyline/docblocks-engine/ai/narration-text';
import { watchPageInterruptions } from '../Speech/resumable-synthesis.js';
import { cutSpeechPieces } from './speech-pieces.js';
import { transcriptParagraphs } from './transcript-paragraphs.js';
import { buildTimingSidecar } from './voice-note-timings.js';

/** Longest recording transcribed: decoding holds it all in memory at once. */
export const MAX_TRANSCRIBE_SECONDS = 60 * 60;
const MAX_RECORDING_BYTES = 256 * 1024 * 1024;
const PROMPT_TAIL_CHARACTERS = 800;
/** How many times one piece is tried again after the app came back on screen. */
const MAX_RESUMES_PER_PIECE = 5;

/** What the job needs from the shell. Paths are workspace paths. */
export interface VoiceNoteTranscriptionHost {
  readonly workspaceId: string;
  /** The note, without a leading slash. */
  readonly path: string;
  /** The document as it is now. */
  readonly read: () => Promise<string>;
  /** Change the document (the open one through its session). */
  readonly rewrite: (change: (source: string) => string) => Promise<void>;
  readonly readFile: (path: string) => Promise<Uint8Array | null>;
  /** Write a file, replacing one already there. */
  readonly writeFile: (path: string, data: Uint8Array) => Promise<void>;
  readonly provider: SpeechInputProvider;
}

export type TranscriptionProgress =
  | { readonly phase: 'reading' }
  | { readonly phase: 'transcribing'; readonly done: number; readonly total: number }
  /** Paused while the app is off screen. */
  | { readonly phase: 'waiting'; readonly done: number; readonly total: number }
  | { readonly phase: 'writing' };

export type TranscriptionJob =
  | {
      readonly status: 'running';
      readonly progress: TranscriptionProgress;
      readonly cancel: () => void;
    }
  | { readonly status: 'done'; readonly timed: boolean; readonly words: number }
  | { readonly status: 'error'; readonly message: string };

/** The workspace path `src` names, relative to the document at `documentPath`. */
export function resolveDocumentRelative(documentPath: string, src: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('/') || src.startsWith('\\')) return null;
  const clean = documentPath.replace(/^\/+/, '');
  const parts = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')).split('/') : [];
  for (const segment of src.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

/** Mono samples at the recognizer's rate. */
async function decodeForSpeech(bytes: Uint8Array, signal: AbortSignal): Promise<Float32Array> {
  if (bytes.byteLength > MAX_RECORDING_BYTES) {
    throw new Error('This recording is too large to transcribe here.');
  }
  let audio: AudioBuffer;
  try {
    const context = new OfflineAudioContext(1, 1, SPEECH_INPUT_SAMPLE_RATE);
    audio = await context.decodeAudioData(bytes.slice().buffer);
  } catch {
    throw new Error('This recording could not be read.');
  }
  signal.throwIfAborted();
  if (audio.duration > MAX_TRANSCRIBE_SECONDS) {
    throw new Error('Notes up to an hour long can be transcribed for now.');
  }
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const data = audio.getChannelData(channel);
    for (let index = 0; index < mono.length; index += 1) {
      mono[index] = mono[index]! + data[index]! / audio.numberOfChannels;
    }
  }
  return mono;
}

/** A piece's transcript, placed on the recording's timeline. */
export function placeSegments(
  transcript: SpeechInputTranscript,
  offsetSec: number,
  endSec: number,
): VoiceNoteTranscriptSegment[] {
  const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
  if (transcript.segments?.length) {
    return transcript.segments
      .filter((segment) => segment.text.trim())
      .map((segment) => {
        const start = round(Math.min(endSec, offsetSec + Math.max(0, segment.start)));
        const end = round(Math.max(start, Math.min(endSec, offsetSec + Math.max(0, segment.end))));
        const words = segment.words
          ?.filter((word) => word.text.trim())
          .map((word) => {
            const wordStart = round(Math.min(endSec, offsetSec + Math.max(0, word.start)));
            return {
              start: wordStart,
              end: round(Math.max(wordStart, Math.min(endSec, offsetSec + Math.max(0, word.end)))),
              text: word.text.trim(),
            };
          });
        return { start, end, text: segment.text.trim(), ...(words?.length ? { words } : {}) };
      });
  }
  // A recognizer without timestamps still places its words within the piece.
  const text = transcript.text.trim();
  return text ? [{ start: round(offsetSec), end: round(endSec), text }] : [];
}

function plainMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.constructor === Error && error.message.length <= 200) {
    return error.message;
  }
  return fallback;
}

/**
 * Run a transcription. Resolves what was written; rejects with a plain
 * message, or with an AbortError when cancelled.
 */
export async function transcribeVoiceNote(
  host: VoiceNoteTranscriptionHost,
  signal: AbortSignal,
  onProgress: (progress: TranscriptionProgress) => void,
): Promise<{ readonly timed: boolean; readonly words: number }> {
  onProgress({ phase: 'reading' });
  const source = await host.read();
  const src = documentNarrationSrc(source);
  if (!src) throw new Error('This document has no recording to transcribe.');
  const audioPath = resolveDocumentRelative(host.path, src);
  if (!audioPath) throw new Error('The recording is outside this workspace.');
  const bytes = await host.readFile(audioPath);
  if (!bytes) throw new Error('The recording could not be found.');
  await host.provider.prepare?.(signal);
  signal.throwIfAborted();
  const pcm = await decodeForSpeech(bytes, signal);
  const rate = SPEECH_INPUT_SAMPLE_RATE;
  const durationSec = pcm.length / rate;
  const pieces = cutSpeechPieces(pcm, rate);
  if (pieces.length === 0) throw new Error('The recording is empty.');

  const page = watchPageInterruptions(document);
  const segments: VoiceNoteTranscriptSegment[] = [];
  try {
    let tail = '';
    for (const [index, piece] of pieces.entries()) {
      onProgress({ phase: 'transcribing', done: index, total: pieces.length });
      const wav = (await encodeMonoPcm16Wav([pcm.subarray(piece.from, piece.to)], rate)).buffer;
      let heard: SpeechInputTranscript | null = null;
      for (let resumes = 0; heard === null; resumes += 1) {
        page.begin();
        try {
          heard = await host.provider.transcribe(wav, {
            signal,
            timestamps: true,
            ...(tail ? { prompt: tail } : {}),
          });
        } catch (error: unknown) {
          if (signal.aborted) throw error;
          if (!page.interrupted || resumes >= MAX_RESUMES_PER_PIECE) throw error;
          onProgress({ phase: 'waiting', done: index, total: pieces.length });
          await page.whenVisible(signal);
          signal.throwIfAborted();
          onProgress({ phase: 'transcribing', done: index, total: pieces.length });
        }
      }
      signal.throwIfAborted();
      segments.push(...placeSegments(heard, piece.from / rate, piece.to / rate));
      const text = heard.text.trim();
      if (text) {
        tail = `${tail} ${text}`.slice(-PROMPT_TAIL_CHARACTERS).replace(/^\S*\s/u, '');
      }
    }
  } finally {
    page.dispose();
  }

  const paragraphs = transcriptParagraphs(segments);
  if (paragraphs.length === 0) throw new Error('No speech was heard in this recording.');
  onProgress({ phase: 'writing' });
  const transcript: VoiceNoteTranscript = {
    version: 1,
    provider: host.provider.id,
    durationSec: Math.round(durationSec * 1000) / 1000,
    segments,
  };
  const transcriptPath = resolveDocumentRelative(host.path, transcriptPathFor(src));
  const timingPath = resolveDocumentRelative(host.path, timingPathFor(src));
  if (!transcriptPath || !timingPath) throw new Error('The recording is outside this workspace.');
  // The transcript first: once the words are in the document, timings can
  // always be rebuilt from it.
  await host.writeFile(transcriptPath, encodeVoiceNoteTranscript(transcript));
  let written = '';
  await host.rewrite((current) => {
    written = insertAfterNarrationLine(current, paragraphs.map(narrationAsMarkdown));
    return written;
  });
  const sidecar = await buildTimingSidecar(written, transcript).catch(() => null);
  if (sidecar) await host.writeFile(timingPath, sidecar.bytes);
  const words = paragraphs.reduce((count, paragraph) => count + paragraph.split(/\s+/).length, 0);
  return { timed: sidecar !== null, words };
}

/* ── Jobs ─────────────────────────────────────────────────────────────── */

const jobs = new Map<string, TranscriptionJob>();
const listeners = new Set<() => void>();

function jobKey(workspaceId: string, path: string): string {
  return `${workspaceId}\n${path.replace(/^\/+/, '')}`;
}

function setJob(key: string, job: TranscriptionJob | null): void {
  if (job) jobs.set(key, job);
  else jobs.delete(key);
  for (const listener of [...listeners]) listener();
}

export function getTranscriptionJob(workspaceId: string, path: string): TranscriptionJob | null {
  return jobs.get(jobKey(workspaceId, path)) ?? null;
}

export function subscribeTranscriptionJobs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Start transcribing a note, unless it already is. */
export function startVoiceNoteTranscription(host: VoiceNoteTranscriptionHost): void {
  const key = jobKey(host.workspaceId, host.path);
  if (jobs.get(key)?.status === 'running') return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  setJob(key, { status: 'running', progress: { phase: 'reading' }, cancel });
  void transcribeVoiceNote(host, controller.signal, (progress) => {
    if (!controller.signal.aborted) setJob(key, { status: 'running', progress, cancel });
  }).then(
    (result) => setJob(key, { status: 'done', ...result }),
    (error: unknown) => {
      if (controller.signal.aborted) setJob(key, null);
      else
        setJob(key, {
          status: 'error',
          message: plainMessage(error, 'The recording could not be transcribed. Try again.'),
        });
    },
  );
}

/** Forget a finished or failed job, so its message goes away. */
export function clearTranscriptionJob(workspaceId: string, path: string): void {
  const key = jobKey(workspaceId, path);
  if (jobs.get(key)?.status !== 'running') setJob(key, null);
}

export function useTranscriptionJob(workspaceId: string, path: string): TranscriptionJob | null {
  const get = useCallback(() => getTranscriptionJob(workspaceId, path), [workspaceId, path]);
  return useSyncExternalStore(subscribeTranscriptionJobs, get, get);
}
