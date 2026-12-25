/**
 * Crash recovery for drafts too large for the synchronous journal.
 *
 * `DocumentRecoveryJournal` writes to localStorage on every keystroke, before
 * the keystroke's turn ends, so a crash at any moment keeps the latest text.
 * localStorage holds a few megabytes per origin, though, and a draft records
 * both its text and the text last saved, so the journal refuses a record
 * above about 1 MB (counted as UTF-16): a document over about 250 KB had no
 * crash recovery at all.
 *
 * This keeps those drafts in IndexedDB, which has room for any document. It
 * is asynchronous, and copying megabytes on every keystroke would cost the
 * editor more than the journal does, so writes are coalesced: the first draft
 * of a document is written at once, and after that at most once per
 * `coalesceMs` (a second) while typing continues, and at once when the page
 * is hidden or unloads. A crash can therefore lose up to about a second of
 * typing in a large document. Documents the journal can hold keep its
 * per-keystroke guarantee; the session sends only the others here.
 *
 * Records follow the journal's rules: one per live session (owner) and
 * document, removed only once a save acknowledges its revision, offered back
 * on reopen whatever owner wrote it, and dropped after `maxAgeMs`.
 */

import type {
  DocumentRecoveryAcknowledgement,
  DocumentRecoveryRecord,
  DocumentRecoveryWrite,
} from './recovery-journal.js';

/** Where the drafts live: an asynchronous key-value store of plain records. */
export interface DocumentRecoveryOverflowStorage {
  keys(): Promise<string[]>;
  get(key: string): Promise<unknown>;
  put(key: string, value: StoredOverflowRecord): Promise<void>;
  delete(key: string): Promise<void>;
}

/** A recovery record as stored here: the journal's fields and its owner. */
export interface StoredOverflowRecord extends DocumentRecoveryRecord {
  ownerId: string;
}

/** Something that reports the page being hidden or unloaded, such as `window`. */
export interface DocumentRecoveryOverflowLifecycle {
  addEventListener(type: 'pagehide' | 'visibilitychange', listener: () => void): void;
}

export interface DocumentRecoveryOverflowOptions {
  /** Longest wait between writes of one document's draft while it changes. Default 1000 ms. */
  readonly coalesceMs?: number;
  /** Most drafts kept; the oldest go first. Default 10. */
  readonly maxEntries?: number;
  /** Drafts older than this are dropped when read. Default 7 days, as the journal. */
  readonly maxAgeMs?: number;
  /** Largest draft kept, text and saved text together, in characters. Default 32 Mi. */
  readonly maxRecordCharacters?: number;
  /**
   * What to listen to for the page being hidden or unloaded, when pending
   * drafts are written at once. Defaults to `window` where there is one;
   * `false` listens to nothing.
   */
  readonly lifecycle?: DocumentRecoveryOverflowLifecycle | false;
  readonly now?: () => number;
}

export const DOCUMENT_RECOVERY_OVERFLOW_DATABASE = 'docblocks-document-recovery';

const DEFAULT_COALESCE_MS = 1_000;
const DEFAULT_MAX_ENTRIES = 10;
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_RECORD_CHARACTERS = 32 * 1024 * 1024;
const OWNER_PATTERN = /^[a-zA-Z0-9-]{1,100}$/u;
const MAX_TARGET_KEY_LENGTH = 4096;

function storageKey(ownerId: string, targetKey: string): string {
  return `${ownerId}|${targetKey}`;
}

function parseStorageKey(key: string): { ownerId: string; targetKey: string } | null {
  const bar = key.indexOf('|');
  if (bar < 1) return null;
  return { ownerId: key.slice(0, bar), targetKey: key.slice(bar + 1) };
}

function isStoredRecord(value: unknown, key: string): value is StoredOverflowRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.ownerId === 'string' &&
    typeof record.targetKey === 'string' &&
    storageKey(record.ownerId, record.targetKey) === key &&
    Number.isSafeInteger(record.generation) &&
    Number.isSafeInteger(record.revision) &&
    typeof record.content === 'string' &&
    (record.persistedContent === null || typeof record.persistedContent === 'string') &&
    typeof record.createdAt === 'number' &&
    typeof record.updatedAt === 'number'
  );
}

function newestFirst(left: DocumentRecoveryRecord, right: DocumentRecoveryRecord): number {
  return right.updatedAt - left.updatedAt || right.revision - left.revision;
}

function isNewer(
  left: Pick<DocumentRecoveryWrite, 'generation' | 'revision'>,
  right: Pick<DocumentRecoveryWrite, 'generation' | 'revision'>,
): boolean {
  return (
    left.generation > right.generation ||
    (left.generation === right.generation && left.revision > right.revision)
  );
}

export class DocumentRecoveryOverflow {
  readonly coalesceMs: number;
  readonly maxRecordCharacters: number;
  private readonly maxEntries: number;
  private readonly maxAgeMs: number;
  readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly owners = new Set<OwnedDocumentRecoveryOverflow>();

  constructor(
    private readonly storage: DocumentRecoveryOverflowStorage,
    options: DocumentRecoveryOverflowOptions = {},
  ) {
    this.coalesceMs = Math.max(0, options.coalesceMs ?? DEFAULT_COALESCE_MS);
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.maxRecordCharacters = options.maxRecordCharacters ?? DEFAULT_MAX_RECORD_CHARACTERS;
    this.now = options.now ?? Date.now;
    const lifecycle =
      options.lifecycle === undefined
        ? (globalThis as { window?: DocumentRecoveryOverflowLifecycle }).window
        : options.lifecycle || undefined;
    if (lifecycle) {
      const flushNow = () => void this.flush();
      lifecycle.addEventListener('pagehide', flushNow);
      lifecycle.addEventListener('visibilitychange', () => {
        const state = (globalThis as { document?: { visibilityState?: string } }).document
          ?.visibilityState;
        if (state === 'hidden') flushNow();
      });
    }
  }

  /** The drafts of one live session, as the journal's `forOwner`. */
  forOwner(ownerId: string): OwnedDocumentRecoveryOverflow {
    if (!OWNER_PATTERN.test(ownerId)) throw new TypeError('Invalid recovery owner.');
    const owner = new OwnedDocumentRecoveryOverflow(this, ownerId);
    this.owners.add(owner);
    return owner;
  }

  /** Every owner's draft of a document, newest first. Expired and malformed ones are removed. */
  list(targetKey: string): Promise<DocumentRecoveryRecord[]> {
    return this.enqueue(async () => {
      const now = this.now();
      const found: StoredOverflowRecord[] = [];
      for (const key of await this.storage.keys()) {
        if (parseStorageKey(key)?.targetKey !== targetKey) continue;
        const value = await this.storage.get(key);
        if (!isStoredRecord(value, key) || now - value.updatedAt > this.maxAgeMs) {
          await this.storage.delete(key);
          continue;
        }
        found.push(value);
      }
      return found.sort(newestFirst).map((record) => ({ ...record }));
    });
  }

  /** Write every pending draft now, as when the page is being hidden. */
  async flush(): Promise<void> {
    await Promise.all([...this.owners].map((owner) => owner.flush()));
  }

  /** @internal Storage work runs one operation at a time, in the order asked. */
  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation);
    // A failure is the caller's to see; it must not stop later operations.
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** @internal */
  async put(record: StoredOverflowRecord): Promise<void> {
    await this.storage.put(storageKey(record.ownerId, record.targetKey), record);
    const keys = await this.storage.keys();
    if (keys.length <= this.maxEntries) return;
    // Over the limit: drop the oldest drafts, never the one just written.
    const others: Array<{ key: string; updatedAt: number }> = [];
    for (const key of keys) {
      if (key === storageKey(record.ownerId, record.targetKey)) continue;
      const value = await this.storage.get(key);
      others.push({ key, updatedAt: isStoredRecord(value, key) ? value.updatedAt : -Infinity });
    }
    others.sort((left, right) => left.updatedAt - right.updatedAt);
    for (const { key } of others.slice(0, keys.length - this.maxEntries)) {
      await this.storage.delete(key);
    }
  }

  /** @internal */
  async remove(ownerId: string, targetKey: string): Promise<void> {
    await this.storage.delete(storageKey(ownerId, targetKey));
  }

  /** @internal Delete a stored record only while it is exactly the one given. */
  async removeExact(record: DocumentRecoveryRecord & { ownerId: string }): Promise<void> {
    const key = storageKey(record.ownerId, record.targetKey);
    const stored = await this.storage.get(key);
    if (
      isStoredRecord(stored, key) &&
      stored.generation === record.generation &&
      stored.revision === record.revision &&
      stored.content === record.content &&
      stored.persistedContent === record.persistedContent
    ) {
      await this.storage.delete(key);
    }
  }
}

interface PendingDraft extends DocumentRecoveryWrite {
  readonly createdAt: number;
}

/** One live session's drafts. Every method returns at once; storage work is queued. */
export class OwnedDocumentRecoveryOverflow {
  /** Drafts waiting for their turn to be written, by document. */
  private readonly pending = new Map<string, PendingDraft>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lastWriteAt = new Map<string, number>();
  /** What this owner has asked storage to hold, by document. */
  private readonly written = new Map<
    string,
    { generation: number; revision: number; createdAt: number }
  >();

  constructor(
    private readonly root: DocumentRecoveryOverflow,
    readonly ownerId: string,
  ) {}

  /**
   * Keep this draft of a document. Returns false when it cannot be kept (it
   * is malformed or larger than `maxRecordCharacters`); the caller then has
   * no recovery for it, as before this store existed.
   */
  write(input: DocumentRecoveryWrite): boolean {
    if (
      typeof input.targetKey !== 'string' ||
      input.targetKey.length === 0 ||
      input.targetKey.length > MAX_TARGET_KEY_LENGTH ||
      !Number.isSafeInteger(input.generation) ||
      !Number.isSafeInteger(input.revision) ||
      input.content.length + (input.persistedContent?.length ?? 0) > this.root.maxRecordCharacters
    ) {
      return false;
    }
    const target = input.targetKey;
    const newest = this.pending.get(target) ?? this.written.get(target);
    if (newest && !isNewer(input, newest)) return true;
    const createdAt =
      this.pending.get(target)?.createdAt ?? this.written.get(target)?.createdAt ?? this.root.now();
    this.pending.set(target, { ...input, createdAt });
    if (this.timers.has(target)) return true;
    const due = (this.lastWriteAt.get(target) ?? -Infinity) + this.root.coalesceMs;
    const wait = due - this.root.now();
    if (wait <= 0) {
      void this.writeNow(target);
    } else {
      this.timers.set(
        target,
        setTimeout(() => void this.writeNow(target), wait),
      );
    }
    return true;
  }

  /** A save made this revision durable: forget drafts it covers, here and in storage. */
  acknowledge(input: DocumentRecoveryAcknowledgement): void {
    const target = input.targetKey;
    const covers = (draft: { generation: number; revision: number } | undefined) =>
      draft !== undefined &&
      draft.generation === input.generation &&
      draft.revision <= input.persistedRevision;
    if (covers(this.pending.get(target))) this.cancel(target);
    if (covers(this.written.get(target))) {
      this.written.delete(target);
      void this.root.enqueue(() => this.root.remove(this.ownerId, target)).catch(() => undefined);
    }
  }

  /** Drop this owner's draft of a document, as the journal's `discard`. */
  discard(targetKey: string): void {
    this.cancel(targetKey);
    if (!this.written.delete(targetKey)) return;
    void this.root.enqueue(() => this.root.remove(this.ownerId, targetKey)).catch(() => undefined);
  }

  /** Retire a recovered draft, whatever owner wrote it, if storage still holds exactly that. */
  acknowledgeRecord(record: DocumentRecoveryRecord): void {
    const ownerId = record.ownerId;
    if (!ownerId) return;
    if (ownerId === this.ownerId) this.written.delete(record.targetKey);
    void this.root
      .enqueue(() => this.root.removeExact({ ...record, ownerId }))
      .catch(() => undefined);
  }

  list(targetKey: string): Promise<DocumentRecoveryRecord[]> {
    return this.root.list(targetKey);
  }

  /** Write every pending draft of this owner now; resolves once storage has them. */
  async flush(): Promise<void> {
    for (const target of [...this.pending.keys()]) void this.writeNow(target);
    // Storage work runs in order, so this settles after those writes and any already under way.
    await this.root.enqueue(async () => undefined);
  }

  private cancel(target: string): void {
    this.pending.delete(target);
    const timer = this.timers.get(target);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(target);
  }

  private writeNow(target: string): Promise<void> {
    const draft = this.pending.get(target);
    this.cancel(target);
    if (!draft) return Promise.resolve();
    const now = this.root.now();
    this.lastWriteAt.set(target, now);
    this.written.set(target, {
      generation: draft.generation,
      revision: draft.revision,
      createdAt: draft.createdAt,
    });
    const record: StoredOverflowRecord = {
      ownerId: this.ownerId,
      targetKey: target,
      generation: draft.generation,
      revision: draft.revision,
      content: draft.content,
      persistedContent: draft.persistedContent,
      createdAt: draft.createdAt,
      updatedAt: now,
    };
    // Best effort, as the journal: a draft that cannot be stored leaves the
    // document exactly as recoverable as it was before this store existed.
    return this.root.enqueue(() => this.root.put(record)).catch(() => undefined);
  }
}

const STORE_NAME = 'drafts';

/**
 * The browser's IndexedDB as overflow storage, or null where there is none
 * (Node, a sandbox that denies it).
 */
export function createIndexedDbRecoveryOverflowStorage(
  options: { readonly databaseName?: string; readonly factory?: IDBFactory } = {},
): DocumentRecoveryOverflowStorage | null {
  let factory: IDBFactory | undefined;
  try {
    factory = options.factory ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  } catch {
    factory = undefined;
  }
  if (!factory) return null;
  const idb = factory;
  const name = options.databaseName ?? DOCUMENT_RECOVERY_OVERFLOW_DATABASE;
  let opening: Promise<IDBDatabase> | null = null;

  const open = (): Promise<IDBDatabase> => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = idb.open(name, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        // Another tab upgrading or deleting the database: let it, and reopen next time.
        database.onversionchange = () => {
          database.close();
          opening = null;
        };
        database.onclose = () => {
          opening = null;
        };
        resolve(database);
      };
      request.onerror = () => {
        opening = null;
        reject(request.error ?? new Error('The recovery database could not be opened.'));
      };
    });
    return opening;
  };

  const run = async <T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const database = await open();
    return new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = operation(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      const fail = () =>
        reject(transaction.error ?? request.error ?? new Error('A recovery write failed.'));
      transaction.onabort = fail;
      transaction.onerror = fail;
    });
  };

  return {
    async keys() {
      const keys = await run('readonly', (store) => store.getAllKeys());
      return keys.filter((key): key is string => typeof key === 'string');
    },
    get: (key) => run('readonly', (store) => store.get(key)),
    async put(key, value) {
      await run('readwrite', (store) => store.put(value, key));
    },
    async delete(key) {
      await run('readwrite', (store) => store.delete(key));
    },
  };
}

let defaultOverflow: DocumentRecoveryOverflow | null | undefined;

/**
 * The page's overflow store over IndexedDB, shared by its sessions, or null
 * where IndexedDB is missing. Made on first use, so importing this module
 * touches no browser API.
 */
export function getDefaultDocumentRecoveryOverflow(): DocumentRecoveryOverflow | null {
  if (defaultOverflow === undefined) {
    const storage = createIndexedDbRecoveryOverflowStorage();
    defaultOverflow = storage ? new DocumentRecoveryOverflow(storage) : null;
  }
  return defaultOverflow;
}
