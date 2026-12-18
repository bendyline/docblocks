/**
 * Recordings in progress, kept on this device while a voice note is being
 * spoken, so a crash, a reload or a phone killing the app loses seconds
 * rather than the note.
 *
 * The recorder appends what it has encoded every few seconds. Nothing
 * reaches the workspace until the person presses Done, so Discard has
 * nothing to clean up there, and a draft never syncs: it is specific to
 * this device, like the Home digests.
 *
 * Keys: `draft/<id>` holds the description as JSON text, and
 * `chunk/<id>/<seq>` each encoded piece in order.
 */

import {
  RawIndexedDBFileSystemStore,
  type IndexedDBFileSystemStore,
  type IndexedDBFileSystemTransaction,
} from '../filesystem/indexeddb-store.js';

const DB_NAME = 'docblocks-voice-notes';
const STORE_NAME = 'drafts';

export const VOICE_NOTE_DRAFT_LIMITS = {
  /** Recordings kept at once; starting another past this refuses. */
  maxDrafts: 8,
  /** Everything one draft may hold (about 20 hours of 64 kbps AAC). */
  maxDraftBytes: 600 * 1024 * 1024,
  /** One appended piece. The recorder hands over a few seconds at a time. */
  maxChunkBytes: 16 * 1024 * 1024,
  maxIdCharacters: 128,
  maxMimeCharacters: 128,
  maxExtensionCharacters: 16,
  maxWorkspaceIdCharacters: 512,
} as const;

/** What is known about a recording in progress. */
export interface VoiceNoteDraft {
  readonly version: 1;
  readonly id: string;
  /** The workspace the note is meant for. */
  readonly workspaceId: string;
  /** When recording began (ms since the epoch). */
  readonly startedAt: number;
  /** When it last grew. */
  readonly updatedAt: number;
  /** The recorder's container and codec, such as `audio/mp4;codecs=mp4a.40.2`. */
  readonly mimeType: string;
  /** The file extension, with its dot, such as `.m4a`. */
  readonly extension: string;
  /** Audio recorded so far, pauses left out. */
  readonly durationMs: number;
  readonly chunks: number;
  readonly bytes: number;
}

export type VoiceNoteDraftStart = Pick<
  VoiceNoteDraft,
  'id' | 'workspaceId' | 'startedAt' | 'mimeType' | 'extension'
>;

export class VoiceNoteDraftError extends Error {
  public constructor(
    public readonly code: 'too-many' | 'too-large' | 'missing' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'VoiceNoteDraftError';
  }
}

const DRAFT_KEYS = [
  'version',
  'id',
  'workspaceId',
  'startedAt',
  'updatedAt',
  'mimeType',
  'extension',
  'durationMs',
  'chunks',
  'bytes',
] as const;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

/** A stored description, or null when it is not exactly the version-1 shape. */
export function parseVoiceNoteDraft(value: unknown): VoiceNoteDraft | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== DRAFT_KEYS.length || !DRAFT_KEYS.every((key) => key in record)) return null;
  const limits = VOICE_NOTE_DRAFT_LIMITS;
  if (record.version !== 1) return null;
  if (!isBoundedText(record.id, limits.maxIdCharacters) || !/^[\w-]+$/.test(record.id)) return null;
  if (!isBoundedText(record.workspaceId, limits.maxWorkspaceIdCharacters)) return null;
  if (!isBoundedText(record.mimeType, limits.maxMimeCharacters)) return null;
  if (
    !isBoundedText(record.extension, limits.maxExtensionCharacters) ||
    !/^\.[a-z0-9]+$/i.test(record.extension)
  ) {
    return null;
  }
  for (const key of ['startedAt', 'updatedAt', 'durationMs', 'chunks', 'bytes'] as const) {
    if (!isCount(record[key])) return null;
  }
  if ((record.bytes as number) > limits.maxDraftBytes) return null;
  return record as unknown as VoiceNoteDraft;
}

const draftKey = (id: string) => `draft/${id}`;
const chunkPrefix = (id: string) => `chunk/${id}/`;
/** Zero-padded so keys sort in recording order. */
const chunkKey = (id: string, seq: number) => `${chunkPrefix(id)}${String(seq).padStart(8, '0')}`;

async function readDraft(
  transaction: IndexedDBFileSystemTransaction,
  id: string,
): Promise<VoiceNoteDraft | null> {
  const text = await transaction.get<unknown>(draftKey(id));
  if (typeof text !== 'string') return null;
  try {
    return parseVoiceNoteDraft(JSON.parse(text));
  } catch {
    return null;
  }
}

async function chunkKeysOf(
  transaction: IndexedDBFileSystemTransaction,
  id: string,
): Promise<string[]> {
  const prefix = chunkPrefix(id);
  return (await transaction.keys()).filter((key) => key.startsWith(prefix)).sort();
}

export interface VoiceNoteDraftStore {
  /** Start keeping a new recording. */
  begin(start: VoiceNoteDraftStart): Promise<VoiceNoteDraft>;
  /** Add the next encoded piece and the duration recorded so far. */
  append(id: string, chunk: Uint8Array, durationMs: number): Promise<VoiceNoteDraft>;
  /** Every recording kept, newest first. Damaged ones are left out. */
  list(): Promise<VoiceNoteDraft[]>;
  /** A recording and its pieces in order, or null when it is not kept. */
  read(
    id: string,
  ): Promise<{ readonly draft: VoiceNoteDraft; readonly chunks: Uint8Array[] } | null>;
  /** Forget a recording and its pieces. Missing is not an error. */
  remove(id: string): Promise<void>;
}

/**
 * The drafts on this device. Pass a store in tests; the default is the
 * browser's IndexedDB.
 */
export function createVoiceNoteDraftStore(
  backing: IndexedDBFileSystemStore = new RawIndexedDBFileSystemStore(DB_NAME, STORE_NAME),
): VoiceNoteDraftStore {
  const limits = VOICE_NOTE_DRAFT_LIMITS;
  return {
    async begin(start) {
      const draft: VoiceNoteDraft = {
        version: 1,
        id: start.id,
        workspaceId: start.workspaceId,
        startedAt: start.startedAt,
        updatedAt: start.startedAt,
        mimeType: start.mimeType,
        extension: start.extension,
        durationMs: 0,
        chunks: 0,
        bytes: 0,
      };
      if (!parseVoiceNoteDraft(draft)) {
        throw new VoiceNoteDraftError('invalid', 'That recording cannot be kept.');
      }
      return backing.transaction('readwrite', async (transaction) => {
        const existing = (await transaction.keys()).filter((key) => key.startsWith('draft/'));
        if (existing.length >= limits.maxDrafts) {
          throw new VoiceNoteDraftError(
            'too-many',
            'Too many unsaved recordings are waiting. Save or discard one first.',
          );
        }
        await transaction.put(draftKey(draft.id), JSON.stringify(draft));
        return draft;
      });
    },

    async append(id, chunk, durationMs) {
      if (chunk.byteLength > limits.maxChunkBytes) {
        throw new VoiceNoteDraftError('too-large', 'That piece of the recording is too large.');
      }
      return backing.transaction('readwrite', async (transaction) => {
        const draft = await readDraft(transaction, id);
        if (!draft) throw new VoiceNoteDraftError('missing', 'The recording is no longer kept.');
        if (draft.bytes + chunk.byteLength > limits.maxDraftBytes) {
          throw new VoiceNoteDraftError('too-large', 'The recording is as long as it can be.');
        }
        // A copy, so a buffer the recorder reuses never changes what was kept.
        await transaction.put(chunkKey(id, draft.chunks), chunk.slice());
        const next: VoiceNoteDraft = {
          ...draft,
          updatedAt: Date.now(),
          durationMs: Math.max(draft.durationMs, Math.round(durationMs)),
          chunks: draft.chunks + 1,
          bytes: draft.bytes + chunk.byteLength,
        };
        await transaction.put(draftKey(id), JSON.stringify(next));
        return next;
      });
    },

    async list() {
      return backing.transaction('readonly', async (transaction) => {
        const drafts: VoiceNoteDraft[] = [];
        for (const key of await transaction.keys()) {
          if (!key.startsWith('draft/')) continue;
          const draft = await readDraft(transaction, key.slice('draft/'.length));
          if (draft) drafts.push(draft);
        }
        return drafts.sort((left, right) => right.startedAt - left.startedAt);
      });
    },

    async read(id) {
      return backing.transaction('readonly', async (transaction) => {
        const draft = await readDraft(transaction, id);
        if (!draft) return null;
        const chunks: Uint8Array[] = [];
        for (const key of await chunkKeysOf(transaction, id)) {
          const value = await transaction.get<unknown>(key);
          if (value instanceof Uint8Array) chunks.push(value);
          else if (value instanceof ArrayBuffer) chunks.push(new Uint8Array(value));
        }
        return { draft, chunks };
      });
    },

    async remove(id) {
      await backing.transaction('readwrite', async (transaction) => {
        for (const key of await chunkKeysOf(transaction, id)) await transaction.delete(key);
        await transaction.delete(draftKey(id));
      });
    },
  };
}
