/**
 * What a recording said, word by word, kept beside it as
 * `<audio>.transcript.json`.
 *
 * The document's text is what the person keeps and edits; this file is the
 * recognizer's own record of when each word was spoken. With it, timings can
 * be matched again to the document after any edit (a cleanup that changes a
 * fifth of the words included) without running the recognizer again, and on
 * a device that has no recognizer at all.
 */

export const VOICE_NOTE_TRANSCRIPT_LIMITS = {
  maxSegments: 20_000,
  maxWordsPerSegment: 2_000,
  maxSegmentCharacters: 10_000,
  maxWordCharacters: 200,
  maxProviderCharacters: 128,
  /** Twelve hours. */
  maxDurationSec: 12 * 60 * 60,
} as const;

export interface VoiceNoteTranscriptWord {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface VoiceNoteTranscriptSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly words?: readonly VoiceNoteTranscriptWord[];
}

export interface VoiceNoteTranscript {
  readonly version: 1;
  /** Which recognizer heard it. */
  readonly provider: string;
  /** The recording's length in seconds. */
  readonly durationSec: number;
  /** In time order, on the recording's own timeline. */
  readonly segments: readonly VoiceNoteTranscriptSegment[];
}

/** The transcript kept beside an audio file referenced as `src`. */
export function transcriptPathFor(src: string): string {
  return `${src}.transcript.json`;
}

/** The timing sidecar Squisq reads beside an audio file referenced as `src`. */
export function timingPathFor(src: string): string {
  return `${src}.timing.json`;
}

function isTime(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}

function hasExactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(record);
  return (
    required.every((key) => key in record) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseWord(value: unknown, maxTime: number): VoiceNoteTranscriptWord | null {
  const record = asRecord(value);
  if (!record || !hasExactKeys(record, ['start', 'end', 'text'])) return null;
  const { start, end, text } = record;
  if (!isTime(start, maxTime) || !isTime(end, maxTime) || end < start) return null;
  if (typeof text !== 'string' || text.length > VOICE_NOTE_TRANSCRIPT_LIMITS.maxWordCharacters) {
    return null;
  }
  return { start, end, text };
}

function parseSegment(value: unknown, maxTime: number): VoiceNoteTranscriptSegment | null {
  const limits = VOICE_NOTE_TRANSCRIPT_LIMITS;
  const record = asRecord(value);
  if (!record || !hasExactKeys(record, ['start', 'end', 'text'], ['words'])) return null;
  const { start, end, text, words } = record;
  if (!isTime(start, maxTime) || !isTime(end, maxTime) || end < start) return null;
  if (typeof text !== 'string' || text.length > limits.maxSegmentCharacters) return null;
  if (words === undefined) return { start, end, text };
  if (!Array.isArray(words) || words.length > limits.maxWordsPerSegment) return null;
  const parsed: VoiceNoteTranscriptWord[] = [];
  for (const word of words) {
    const next = parseWord(word, maxTime);
    if (!next) return null;
    parsed.push(next);
  }
  return { start, end, text, words: parsed };
}

/** A stored transcript, or null unless it is exactly the version-1 shape within bounds. */
export function parseVoiceNoteTranscript(value: unknown): VoiceNoteTranscript | null {
  const limits = VOICE_NOTE_TRANSCRIPT_LIMITS;
  const record = asRecord(value);
  if (!record || !hasExactKeys(record, ['version', 'provider', 'durationSec', 'segments'])) {
    return null;
  }
  const { version, provider, durationSec, segments } = record;
  if (version !== 1) return null;
  if (
    typeof provider !== 'string' ||
    provider.length === 0 ||
    provider.length > limits.maxProviderCharacters
  ) {
    return null;
  }
  if (!isTime(durationSec, limits.maxDurationSec)) return null;
  if (!Array.isArray(segments) || segments.length > limits.maxSegments) return null;
  // Recognizers round; allow a little past the decoded length.
  const maxTime = durationSec + 5;
  const parsed: VoiceNoteTranscriptSegment[] = [];
  for (const segment of segments) {
    const next = parseSegment(segment, maxTime);
    if (!next) return null;
    parsed.push(next);
  }
  return { version: 1, provider, durationSec, segments: parsed };
}

/** Parse transcript bytes as read from storage; null when they are not a transcript. */
export function decodeVoiceNoteTranscript(bytes: Uint8Array): VoiceNoteTranscript | null {
  try {
    return parseVoiceNoteTranscript(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

/** The bytes to store. Throws when the transcript would not read back. */
export function encodeVoiceNoteTranscript(transcript: VoiceNoteTranscript): Uint8Array {
  if (!parseVoiceNoteTranscript(transcript)) {
    throw new Error('That transcript is too large or malformed to keep.');
  }
  return new TextEncoder().encode(`${JSON.stringify(transcript)}\n`);
}
