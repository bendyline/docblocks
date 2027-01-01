// Import from the defining host modules, not the host barrel: the barrel
// re-exports filesystem-v2.ts, which depends back on this package.
import { maybeGetDocBlocksHost } from '../host/index.js';
import {
  FILE_SYSTEM_DIRECTORY_LIMITS,
  FILE_SYSTEM_ENUMERATION_LIMITS as ENUMERATION_LIMITS,
  FILE_SYSTEM_TRANSFER_LIMITS as TRANSFER_LIMITS,
  type DocBlocksHostFsV2API,
  type HostFileSystemEnumerationStep,
  type HostFileSystemReadTransfer,
  type HostFileSystemV2Result,
  type HostFileSystemV2WatchMessage,
} from '../host/filesystem-v2.js';
import { HOST_WIRE_LIMITS, isBoundedBytePayload, isBoundedString } from '../host/wire-policy.js';
import {
  FsError,
  deserializeFsError,
  fsErrorFromUnknown,
  isFsErrorCode,
  isSerializedFsError,
  type FsOperation,
} from './fs-error.js';
import {
  WORKSPACE_ROOT,
  parseWorkspacePath,
  workspacePathBasename,
  workspacePathDirname,
  type WorkspacePath,
} from './workspace-path.js';
import { parseFileSystemCapabilities } from './capabilities.js';
import { copyBytes } from './internal/bytes.js';
import { compareSnapshotsByPath, compareText } from './internal/entry-order.js';
import { isRecord } from './internal/records.js';
import {
  parseFileSystemVersion,
  type FileSystemCreateDirectoryOptions,
  type FileSystemDirectorySnapshot,
  type FileSystemEntryReadIssue,
  type FileSystemEntrySnapshot,
  type FileSystemEnumerateOptions,
  type FileSystemEnumerationPage,
  type FileSystemFileRead,
  type FileSystemFileSnapshot,
  type FileSystemMoveOptions,
  type FileSystemProviderCapabilities,
  type FileSystemProviderV2,
  type FileSystemRemoveOptions,
  type FileSystemRemoveResult,
  type FileSystemSnapshot,
  type FileSystemSnapshotEntry,
  type FileSystemWatchEvent,
  type FileSystemWatchOptions,
  type FileSystemWatchSubscription,
  type FileSystemWriteOptions,
} from './v2.js';

export interface HostFileSystemClientOptions {
  readonly capabilities: FileSystemProviderCapabilities;
  readonly limits?: { readonly fileBytes: number; readonly chunkBytes: number };
  readonly transport?: DocBlocksHostFsV2API;
}

interface ClientWatcher {
  readonly listener: (event: FileSystemWatchEvent) => void;
  readonly onError: FileSystemWatchOptions['onError'];
}

let fallbackInstanceSequence = 0;

function getHostFsV2(operation: FsOperation): DocBlocksHostFsV2API {
  const host = maybeGetDocBlocksHost();
  if (!host?.fsV2) {
    throw new FsError('not-supported', 'Native filesystem v2 host is unavailable.', {
      operation,
    });
  }
  return host.fsV2;
}

/** Renderer client for a native host filesystem, with explicit backend guarantees. */
export class HostFileSystemProviderV2 implements FileSystemProviderV2 {
  public readonly id: string;
  public readonly label: string;
  public readonly capabilities: FileSystemProviderCapabilities;
  private readonly limits: { readonly fileBytes: number; readonly chunkBytes: number };
  private readonly transport?: DocBlocksHostFsV2API;

  private readonly rootPath: string;
  private readonly instanceId = createInstanceId();
  private readonly watchers = new Map<string, ClientWatcher>();
  private readonly subscriptions = new Set<FileSystemWatchSubscription>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private openPromise: Promise<void> | null = null;
  private removeWatchBridge: (() => void) | null = null;
  private disposePromise: Promise<void> | null = null;
  private hostOpened = false;
  private disposed = false;

  public constructor(
    id: string,
    label: string,
    rootPath: string,
    options: HostFileSystemClientOptions,
  ) {
    this.id = id;
    this.label = label;
    this.rootPath = rootPath;
    this.capabilities = parseFileSystemCapabilities(options.capabilities);
    this.limits = options.limits ?? TRANSFER_LIMITS;
    if (
      !Number.isSafeInteger(this.limits.fileBytes) ||
      this.limits.fileBytes < 1 ||
      this.limits.fileBytes > TRANSFER_LIMITS.fileBytes ||
      !Number.isSafeInteger(this.limits.chunkBytes) ||
      this.limits.chunkBytes < 1 ||
      this.limits.chunkBytes > TRANSFER_LIMITS.chunkBytes ||
      this.limits.chunkBytes > this.limits.fileBytes
    ) {
      throw new TypeError('Invalid native filesystem transfer limits.');
    }
    this.transport = options.transport;
  }

  public getRootPath(): string {
    return this.rootPath;
  }

  public async stat(path: WorkspacePath): Promise<FileSystemEntrySnapshot | null> {
    const canonical = parseWorkspacePath(String(path));
    return this.request(
      'stat',
      () => this.getTransport('stat').stat(this.instanceId, canonical),
      (value) => (value ? normalizeEntry(value) : null),
    );
  }

  public async readFile(path: WorkspacePath): Promise<FileSystemFileRead | null> {
    const canonical = parseWorkspacePath(String(path));
    return this.request(
      'read',
      async () => {
        const host = this.getTransport('read');
        const value = unwrap(await host.readFile(this.instanceId, canonical), 'read');
        if (!value) return { ok: true, value: null };
        // Untrusted until normalized: the type says what the host promised, not what it sent.
        if (typeof value !== 'object') {
          throw new TypeError('Filesystem transport returned an invalid file read.');
        }
        // A file larger than one message arrives as a transfer the host began.
        if ('transferId' in value) {
          return { ok: true, value: await this.readTransferredFile(host, canonical, value) };
        }
        const entry = normalizeFile(value.entry);
        const data = copyWireBuffer(value.data);
        if (data.byteLength !== entry.size) {
          throw new TypeError('Filesystem transport returned file bytes with the wrong size.');
        }
        return { ok: true, value: Object.freeze({ entry, data }) };
      },
      (value) => value,
    );
  }

  public async readDirectory(path: WorkspacePath): Promise<readonly FileSystemEntrySnapshot[]> {
    const canonical = parseWorkspacePath(String(path));
    return this.request(
      'list',
      () => this.getTransport('list').readDirectory(this.instanceId, canonical),
      (value) => normalizeDirectoryListing(value, canonical),
    );
  }

  /** Recursive metadata listing in pages; `not-supported` from an older preload. */
  public async *enumerate(
    path: WorkspacePath,
    options: FileSystemEnumerateOptions = {},
  ): AsyncGenerator<FileSystemEnumerationPage> {
    const canonical = parseWorkspacePath(String(path));
    const host = this.getTransport('list');
    const { beginEnumerate, continueEnumerate, closeEnumerate } = host;
    if (!beginEnumerate || !continueEnumerate || !closeEnumerate) {
      throw new FsError('not-supported', 'This host cannot list a folder recursively.', {
        operation: 'list',
        path: canonical,
      });
    }
    const seen: EnumerationSeen = { directories: new Set([canonical]), paths: new Set() };
    options.signal?.throwIfAborted();
    let step = await this.request(
      'list',
      () => beginEnumerate.call(host, this.instanceId, canonical),
      (value) => normalizeEnumerationStep(value, canonical, seen),
    );
    try {
      for (;;) {
        yield step.page;
        const cursor = step.cursor;
        if (cursor === null) return;
        options.signal?.throwIfAborted();
        step = await this.request(
          'list',
          () => continueEnumerate.call(host, this.instanceId, cursor),
          (value) => normalizeEnumerationStep(value, canonical, seen),
        );
      }
    } finally {
      // Stopped early (a consumer's limit, an abort, a bad page): release the host's walk.
      if (step.cursor !== null) {
        void closeEnumerate.call(host, this.instanceId, step.cursor).catch(() => undefined);
      }
    }
  }

  public async writeFile(
    path: WorkspacePath,
    data: ArrayBuffer | Uint8Array,
    options?: FileSystemWriteOptions,
  ): Promise<FileSystemFileSnapshot> {
    const canonical = parseWorkspacePath(String(path));
    this.assertOpen('write');
    // Reject before copying or sending a large file through the bridge.
    if (data.byteLength > this.limits.fileBytes) {
      throw new FsError('quota-exceeded', 'This file exceeds this host’s file size limit.', {
        operation: 'write',
        path: canonical,
      });
    }
    const owned = copyBytes(data);
    return this.request(
      'write',
      async () => {
        const host = this.getTransport('write');
        if (
          owned.byteLength > this.limits.chunkBytes &&
          host.beginWrite &&
          host.writeChunk &&
          host.finishWrite &&
          host.closeTransfer
        ) {
          const id = normalizeTransferId(
            unwrap(
              await host.beginWrite(this.instanceId, canonical, owned.byteLength, options),
              'write',
            ),
          );
          try {
            for (let offset = 0; offset < owned.byteLength; offset += this.limits.chunkBytes) {
              unwrap(
                await host.writeChunk(
                  this.instanceId,
                  id,
                  offset,
                  owned.slice(offset, offset + this.limits.chunkBytes),
                ),
                'write',
              );
            }
            return await host.finishWrite(this.instanceId, id);
          } finally {
            unwrap(await host.closeTransfer(this.instanceId, id), 'write');
          }
        }
        if (owned.byteLength > HOST_WIRE_LIMITS.binaryBytes) {
          throw new FsError(
            'not-supported',
            'This host does not support large file transfers. Update DocBlocks and retry.',
          );
        }
        return host.writeFile(this.instanceId, canonical, owned, options);
      },
      normalizeFile,
    );
  }

  /** Continue a read transfer the host began in answer to `readFile`, then release it. */
  private async readTransferredFile(
    host: DocBlocksHostFsV2API,
    path: WorkspacePath,
    transfer: HostFileSystemReadTransfer,
  ): Promise<FileSystemFileRead> {
    if (Object.keys(transfer).some((key) => key !== 'transferId' && key !== 'entry')) {
      throw new TypeError('Filesystem returned an invalid transfer.');
    }
    const id = normalizeTransferId(transfer.transferId);
    if (!host.readChunk || !host.closeTransfer) {
      throw new FsError('not-supported', 'Large file transfers are unavailable.', {
        operation: 'read',
        path,
      });
    }
    try {
      const entry = normalizeFile(transfer.entry);
      if (entry.path !== path || entry.size > this.limits.fileBytes) {
        throw new TypeError('Filesystem transfer returned an invalid file.');
      }
      const data = new Uint8Array(entry.size);
      for (let offset = 0; offset < data.byteLength; ) {
        const chunk = unwrap(await host.readChunk(this.instanceId, id, offset), 'read');
        if (
          !isBoundedBytePayload(chunk, this.limits.chunkBytes) ||
          chunk.byteLength === 0 ||
          offset + chunk.byteLength > data.byteLength
        ) {
          throw new TypeError('Filesystem transfer returned an invalid chunk.');
        }
        data.set(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
      }
      return Object.freeze({ entry, data: data.buffer });
    } finally {
      unwrap(await host.closeTransfer(this.instanceId, id), 'read');
    }
  }

  public async createDirectory(
    path: WorkspacePath,
    options?: FileSystemCreateDirectoryOptions,
  ): Promise<FileSystemDirectorySnapshot> {
    const canonical = parseWorkspacePath(String(path));
    return this.request(
      'create-directory',
      () =>
        this.getTransport('create-directory').createDirectory(this.instanceId, canonical, options),
      normalizeDirectory,
    );
  }

  public async remove(
    path: WorkspacePath,
    options?: FileSystemRemoveOptions,
  ): Promise<FileSystemRemoveResult> {
    const canonical = parseWorkspacePath(String(path));
    return this.request(
      'remove',
      () => this.getTransport('remove').remove(this.instanceId, canonical, options),
      normalizeRemoveResult,
    );
  }

  public async move(
    oldPath: WorkspacePath,
    newPath: WorkspacePath,
    options?: FileSystemMoveOptions,
  ): Promise<FileSystemEntrySnapshot> {
    const source = parseWorkspacePath(String(oldPath));
    const destination = parseWorkspacePath(String(newPath));
    return this.request(
      'move',
      () => this.getTransport('move').move(this.instanceId, source, destination, options),
      normalizeEntry,
    );
  }

  public async snapshot(): Promise<FileSystemSnapshot> {
    return this.request(
      'snapshot',
      () => this.getTransport('snapshot').snapshot(this.instanceId),
      normalizeSnapshot,
    );
  }

  public watch(
    listener: (event: FileSystemWatchEvent) => void,
    options: FileSystemWatchOptions = {},
  ): FileSystemWatchSubscription {
    this.assertOpen('watch');
    this.ensureWatchBridge();
    const subscriptionId = createInstanceId();
    const watcher: ClientWatcher = { listener, onError: options.onError };
    this.watchers.set(subscriptionId, watcher);
    let closed = false;
    let subscribed = false;
    let closePromise: Promise<void> | null = null;
    const ready = this.ensureOpen('watch')
      .then(async () => {
        if (closed) return;
        unwrap(
          await this.getTransport('watch').watchSubscribe(this.instanceId, subscriptionId),
          'watch',
        );
        subscribed = true;
      })
      .catch((error: unknown) => {
        closed = true;
        this.watchers.delete(subscriptionId);
        const typed = error instanceof FsError ? error : new FsError('io', String(error));
        try {
          watcher.onError?.(typed);
        } catch {
          // Isolate observers.
        }
        throw typed;
      });

    const subscription: FileSystemWatchSubscription = {
      get closed() {
        return closed;
      },
      ready,
      dispose: () => {
        if (closePromise) return closePromise;
        closed = true;
        this.watchers.delete(subscriptionId);
        this.subscriptions.delete(subscription);
        closePromise = (async () => {
          await ready.catch(() => undefined);
          if (subscribed) {
            unwrap(
              await this.getTransport('watch').watchUnsubscribe(this.instanceId, subscriptionId),
              'watch',
            );
          }
        })();
        return closePromise;
      },
    };
    this.subscriptions.add(subscription);
    return subscription;
  }

  public dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.disposePromise = (async () => {
      await Promise.allSettled([...this.inFlight]);
      await Promise.all([...this.subscriptions].map((subscription) => subscription.dispose()));
      try {
        if (this.openPromise) {
          try {
            await this.openPromise;
          } catch {
            // A failed request normally creates no host record. `hostOpened`
            // separately tracks a successful open whose response validation
            // failed after the main-side record had already been published.
          }
        }
        if (this.hostOpened) {
          try {
            unwrap(await this.getTransport('dispose').dispose(this.instanceId), 'dispose');
          } catch (error: unknown) {
            if (!(error instanceof FsError && error.code === 'closed')) throw error;
          } finally {
            this.hostOpened = false;
          }
        }
      } finally {
        this.removeWatchBridge?.();
        this.removeWatchBridge = null;
      }
    })();
    return this.disposePromise;
  }

  private request<T, U>(
    operation: FsOperation,
    send: () => Promise<HostFileSystemV2Result<T>>,
    normalize: (value: T) => U,
  ): Promise<U> {
    this.assertOpen(operation);
    const promise = this.ensureOpen(operation).then(async () => {
      try {
        return normalize(unwrap(await send(), operation));
      } catch (error: unknown) {
        throw transportErrorFromUnknown(error, operation);
      }
    });
    this.inFlight.add(promise);
    void promise.then(
      () => this.inFlight.delete(promise),
      () => this.inFlight.delete(promise),
    );
    return promise;
  }

  private ensureOpen(operation: FsOperation): Promise<void> {
    this.assertOpen(operation);
    if (!this.openPromise) {
      const attempt = this.getTransport(operation)
        .open({
          instanceId: this.instanceId,
          providerId: this.id,
          label: this.label,
        })
        .then((result) => {
          if (isRecord(result) && result.ok === true) this.hostOpened = true;
          const capabilities = unwrap(result, operation);
          assertCapabilities(capabilities, this.capabilities, operation);
        })
        .catch((error: unknown) => {
          const typed = withOperation(fsErrorFromUnknown(error, { operation }), operation);
          if (typed.retryable && this.openPromise === attempt) this.openPromise = null;
          throw typed;
        });
      this.openPromise = attempt;
    }
    return this.openPromise;
  }

  private ensureWatchBridge(): void {
    if (this.removeWatchBridge) return;
    this.removeWatchBridge = this.getTransport('watch').onWatchMessage((message) =>
      this.handleWatchMessage(message),
    );
  }

  private handleWatchMessage(message: HostFileSystemV2WatchMessage): void {
    if (message.instanceId !== this.instanceId) return;
    const watcher = this.watchers.get(message.subscriptionId);
    if (!watcher) return;
    if (message.kind === 'error') {
      const typed = isSerializedFsError(message.error)
        ? deserializeFsError(message.error)
        : invalidTransport('watch', 'Filesystem transport returned an invalid watch error.');
      try {
        watcher.onError?.(typed);
      } catch {
        // Isolate observers.
      }
      return;
    }

    let event: FileSystemWatchEvent;
    try {
      event = normalizeWatchEvent(message.event);
    } catch (error: unknown) {
      try {
        watcher.onError?.(transportErrorFromUnknown(error, 'watch'));
      } catch {
        // Isolate observers.
      }
      return;
    }
    try {
      watcher.listener(event);
    } catch {
      // Watch callbacks are observational.
    }
  }

  private getTransport(operation: FsOperation): DocBlocksHostFsV2API {
    return this.transport ?? getHostFsV2(operation);
  }

  private assertOpen(operation: FsOperation): void {
    if (!this.disposed) return;
    throw new FsError('disposed', 'Filesystem provider is disposed.', { operation });
  }
}

function unwrap<T>(result: HostFileSystemV2Result<T>, operation: FsOperation): T {
  if (!isRecord(result) || typeof result.ok !== 'boolean') {
    throw invalidTransport(operation, 'Filesystem transport returned an invalid result envelope.');
  }
  if (result.ok) {
    if (!('value' in result)) {
      throw invalidTransport(operation, 'Filesystem transport omitted a result value.');
    }
    return result.value;
  }
  if (!isSerializedFsError(result.error)) {
    throw invalidTransport(operation, 'Filesystem transport returned an invalid error envelope.');
  }
  throw deserializeFsError(result.error);
}

function normalizeTransferId(value: unknown): string {
  if (!isBoundedString(value, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
    throw new TypeError('Filesystem returned an invalid transfer ID.');
  }
  return value;
}

function normalizeEntry(entry: FileSystemEntrySnapshot): FileSystemEntrySnapshot {
  if (!isRecord(entry)) throw new TypeError('Expected a filesystem entry object.');
  if (typeof entry.path !== 'string')
    throw new TypeError('Filesystem entry path must be a string.');
  if (typeof entry.name !== 'string')
    throw new TypeError('Filesystem entry name must be a string.');
  if (typeof entry.lastModified !== 'string') {
    throw new TypeError('Filesystem entry timestamp must be a string.');
  }
  const path = parseWorkspacePath(entry.path);
  if (entry.name !== workspacePathBasename(path)) {
    throw new TypeError('Filesystem entry name does not match its canonical path.');
  }
  const common = {
    path,
    name: entry.name,
    version: parseFileSystemVersion(entry.version),
    lastModified: new Date(entry.lastModified).toISOString(),
  };
  if (entry.kind === 'file') {
    if (!isNonNegativeSafeInteger(entry.size)) {
      throw new TypeError('Filesystem file size must be a non-negative safe integer.');
    }
    const readIssue = normalizeReadIssue(entry.readIssue);
    const onlineOnly: unknown = entry.onlineOnly;
    if (onlineOnly !== undefined && onlineOnly !== true) {
      throw new TypeError('Filesystem entry online-only flag must be true when present.');
    }
    return Object.freeze({
      ...common,
      kind: 'file',
      size: entry.size,
      ...(readIssue ? { readIssue } : {}),
      ...(onlineOnly === true ? { onlineOnly: true as const } : {}),
    });
  }
  if (entry.kind === 'directory') {
    if (entry.size !== null) throw new TypeError('Filesystem directory size must be null.');
    return Object.freeze({ ...common, kind: 'directory', size: null });
  }
  throw new TypeError('Unknown filesystem entry kind.');
}

function normalizeReadIssue(value: unknown): FileSystemEntryReadIssue | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !isFsErrorCode(value.code) ||
    !isBoundedString(value.message, HOST_WIRE_LIMITS.messageCharacters, 1)
  ) {
    throw new TypeError('Filesystem entry read issue is malformed.');
  }
  return Object.freeze({ code: value.code, message: value.message });
}

function normalizeDirectoryListing(
  value: readonly FileSystemEntrySnapshot[],
  parent: WorkspacePath,
): readonly FileSystemEntrySnapshot[] {
  if (!Array.isArray(value) || value.length > FILE_SYSTEM_DIRECTORY_LIMITS.entries) {
    throw new TypeError('Expected a bounded filesystem directory listing.');
  }
  const entries = value.map(normalizeEntry);
  const seen = new Set<WorkspacePath>();
  for (const entry of entries) {
    if (entry.path === WORKSPACE_ROOT || workspacePathDirname(entry.path) !== parent) {
      throw new TypeError('Filesystem listing contained a non-child entry.');
    }
    if (seen.has(entry.path)) throw new TypeError('Filesystem listing contained a duplicate path.');
    seen.add(entry.path);
  }
  const ordered = [...entries].sort(compareSnapshotsByPath);
  if (ordered.some((entry, index) => entry.path !== entries[index]?.path)) {
    throw new TypeError('Filesystem listing was not in canonical deterministic order.');
  }
  return Object.freeze(entries);
}

/** What an enumeration has reported so far, so each page can be checked against it. */
interface EnumerationSeen {
  readonly directories: Set<WorkspacePath>;
  readonly paths: Set<WorkspacePath>;
}

/**
 * One enumeration step: every entry strictly inside `root`, never repeated,
 * its parent folder already reported (or `root`), unreadable folders among
 * those reported, the page within the bridge's size.
 */
function normalizeEnumerationStep(
  value: HostFileSystemEnumerationStep,
  root: WorkspacePath,
  seen: EnumerationSeen,
): HostFileSystemEnumerationStep {
  if (!isRecord(value) || !hasExactKeys(value, ['cursor', 'page'])) {
    throw new TypeError('Expected a filesystem enumeration step.');
  }
  const { cursor, page } = value;
  if (cursor !== null && !isBoundedString(cursor, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
    throw new TypeError('Filesystem enumeration returned an invalid cursor.');
  }
  if (!isRecord(page) || !hasExactKeys(page, ['entries', 'unreadable'])) {
    throw new TypeError('Expected a filesystem enumeration page.');
  }
  const { entries, unreadable } = page as { entries: unknown; unreadable: unknown };
  if (
    !Array.isArray(entries) ||
    !Array.isArray(unreadable) ||
    entries.length + unreadable.length > ENUMERATION_LIMITS.pageEntries
  ) {
    throw new TypeError('Filesystem enumeration page was malformed or too large.');
  }
  const normalized = (entries as FileSystemEntrySnapshot[]).map((entry) => {
    const checked = normalizeEntry(entry);
    if (!seen.directories.has(workspacePathDirname(checked.path)) || checked.path === root) {
      throw new TypeError('Filesystem enumeration reported an entry outside its folders.');
    }
    if (seen.paths.has(checked.path)) {
      throw new TypeError('Filesystem enumeration reported a path twice.');
    }
    seen.paths.add(checked.path);
    if (checked.kind === 'directory') seen.directories.add(checked.path);
    return checked;
  });
  const folders = (unreadable as unknown[]).map((folder) => {
    const path = parseWorkspacePath(typeof folder === 'string' ? folder : '\0');
    if (!seen.directories.has(path) || path === root) {
      throw new TypeError('Filesystem enumeration marked an unknown folder unreadable.');
    }
    return path;
  });
  return Object.freeze({
    cursor,
    page: Object.freeze({ entries: Object.freeze(normalized), unreadable: Object.freeze(folders) }),
  });
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(record, key))
  );
}

function normalizeFile(entry: FileSystemFileSnapshot): FileSystemFileSnapshot {
  const normalized = normalizeEntry(entry);
  if (normalized.kind !== 'file') throw new TypeError('Expected a file snapshot.');
  return normalized;
}

function normalizeDirectory(entry: FileSystemDirectorySnapshot): FileSystemDirectorySnapshot {
  const normalized = normalizeEntry(entry);
  if (normalized.kind !== 'directory') throw new TypeError('Expected a directory snapshot.');
  return normalized;
}

function normalizeSnapshot(snapshot: FileSystemSnapshot): FileSystemSnapshot {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.entries)) {
    throw new TypeError('Expected a filesystem snapshot object.');
  }
  const version = parseFileSystemVersion(snapshot.version);
  const entries: FileSystemSnapshotEntry[] = snapshot.entries.map((entry) => {
    if (entry.kind === 'file') {
      const file = normalizeFile(entry);
      const data = copyWireBuffer(entry.data);
      if (data.byteLength !== file.size) {
        throw new TypeError('Filesystem snapshot file bytes have the wrong size.');
      }
      return Object.freeze({ ...file, data });
    }
    if (entry.kind === 'directory') return normalizeDirectory(entry);
    throw new TypeError('Unknown filesystem snapshot entry kind.');
  });
  const roots = entries.filter((entry) => entry.path === WORKSPACE_ROOT);
  if (roots.length !== 1 || roots[0]?.kind !== 'directory' || roots[0].version !== version) {
    throw new TypeError('Filesystem snapshot must contain one matching root directory.');
  }
  const seen = new Set<WorkspacePath>();
  for (const entry of entries) {
    if (seen.has(entry.path))
      throw new TypeError('Filesystem snapshot contained a duplicate path.');
    seen.add(entry.path);
  }
  const ordered = [...entries].sort((left, right) => compareText(left.path, right.path));
  if (ordered.some((entry, index) => entry.path !== entries[index]?.path)) {
    throw new TypeError('Filesystem snapshot was not in canonical deterministic order.');
  }
  return Object.freeze({
    version,
    entries: Object.freeze(entries),
  });
}

function normalizeWatchEvent(event: FileSystemWatchEvent): FileSystemWatchEvent {
  if (!isRecord(event)) throw new TypeError('Expected a filesystem watch event object.');
  if (!isPositiveSafeInteger(event.sequence)) {
    throw new TypeError('Filesystem watch sequence must be a positive safe integer.');
  }
  if (!isWatchOrigin(event.origin)) throw new TypeError('Unknown filesystem watch origin.');
  if (typeof event.path !== 'string') throw new TypeError('Watch event path must be a string.');
  const path = parseWorkspacePath(event.path);
  if (event.type === 'overflow') {
    if (
      event.kind !== null ||
      event.destinationPath !== null ||
      event.version !== null ||
      event.previousVersion !== null
    ) {
      throw new TypeError('Filesystem overflow event has entry-specific fields.');
    }
    return Object.freeze({
      sequence: event.sequence,
      origin: event.origin,
      type: 'overflow',
      kind: null,
      path,
      destinationPath: null,
      version: null,
      previousVersion: null,
    });
  }
  if (!isEntryWatchType(event.type)) throw new TypeError('Unknown filesystem watch event type.');
  if (event.kind !== 'file' && event.kind !== 'directory') {
    throw new TypeError('Unknown filesystem watch entry kind.');
  }
  const destinationPath =
    event.destinationPath === null
      ? null
      : typeof event.destinationPath === 'string'
        ? parseWorkspacePath(event.destinationPath)
        : (() => {
            throw new TypeError('Watch destination path must be a string or null.');
          })();
  if ((event.type === 'moved') !== (destinationPath !== null)) {
    throw new TypeError('Only moved watch events may have a destination path.');
  }
  return Object.freeze({
    sequence: event.sequence,
    origin: event.origin,
    type: event.type,
    kind: event.kind,
    path,
    destinationPath,
    version: event.version === null ? null : parseFileSystemVersion(event.version),
    previousVersion:
      event.previousVersion === null ? null : parseFileSystemVersion(event.previousVersion),
  });
}

function normalizeRemoveResult(value: FileSystemRemoveResult): FileSystemRemoveResult {
  if (!isRecord(value) || typeof value.removed !== 'boolean') {
    throw new TypeError('Filesystem transport returned an invalid remove result.');
  }
  return Object.freeze({ removed: value.removed, version: parseFileSystemVersion(value.version) });
}

function assertCapabilities(
  input: unknown,
  expected: FileSystemProviderCapabilities,
  operation: FsOperation,
): void {
  const value = parseFileSystemCapabilities(input);
  for (const key of Object.keys(expected) as Array<keyof FileSystemProviderCapabilities>) {
    if (value[key] !== expected[key]) {
      throw invalidTransport(operation, `Filesystem host capability mismatch: ${key}.`);
    }
  }
}

function isWatchOrigin(value: unknown): value is FileSystemWatchEvent['origin'] {
  return value === 'local' || value === 'external' || value === 'unknown';
}

function isEntryWatchType(
  value: unknown,
): value is Exclude<FileSystemWatchEvent['type'], 'overflow'> {
  return value === 'created' || value === 'modified' || value === 'removed' || value === 'moved';
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return isNonNegativeSafeInteger(value) && value > 0;
}

function invalidTransport(operation: FsOperation, message: string): FsError {
  return new FsError('io', message, { operation, retryable: false });
}

function transportErrorFromUnknown(error: unknown, operation: FsOperation): FsError {
  if (error instanceof TypeError) return invalidTransport(operation, error.message);
  return withOperation(fsErrorFromUnknown(error, { operation }), operation);
}

function withOperation(error: FsError, operation: FsOperation): FsError {
  if (error.operation === operation) return error;
  return new FsError(error.code, error.message, {
    operation,
    path: error.path ?? undefined,
    destinationPath: error.destinationPath ?? undefined,
    retryable: error.retryable,
  });
}

function copyWireBuffer(data: ArrayBuffer): ArrayBuffer {
  if (Object.prototype.toString.call(data) !== '[object ArrayBuffer]') {
    throw new TypeError('Expected an ArrayBuffer from the filesystem transport.');
  }
  return data.slice(0);
}

function createInstanceId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto);
  fallbackInstanceSequence += 1;
  return `electron-fs-v2-${Date.now()}-${fallbackInstanceSequence}`;
}
