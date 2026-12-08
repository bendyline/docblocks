import { createHash, randomUUID } from 'node:crypto';
import type { BigIntStats, Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  FsError,
  SQUISQ_RUNTIME_DIRECTORY_NAME,
  WORKSPACE_METADATA_DIRECTORY_NAME,
  WORKSPACE_ROOT,
  fsErrorFromUnknown,
  isCompanionDirectoryName,
  isEnumeratedWorkspaceEntryName,
  isIgnoredWorkspaceEntryName,
  isMarkdownFileName,
  parseFileSystemVersion,
  parseWorkspacePath,
  workspacePathBasename,
  workspacePathContains,
  workspacePathDirname,
  workspacePathJoin,
  type FileSystemCreateDirectoryOptions,
  type FileSystemDirectorySnapshot,
  type FileSystemEntryReadIssue,
  type FileSystemEntryWatchEvent,
  type FileSystemEntrySnapshot,
  type FileSystemEnumerateOptions,
  type FileSystemEnumerationPage,
  type FileSystemFileRead,
  type FileSystemFileSnapshot,
  type FileSystemMoveOptions,
  type FileSystemOverflowWatchEvent,
  type FileSystemProviderCapabilities,
  type FileSystemProviderV2,
  type FileSystemRemoveOptions,
  type FileSystemRemoveResult,
  type FileSystemSnapshot,
  type FileSystemSnapshotEntry,
  type FileSystemSnapshotFile,
  type FileSystemVersion,
  type FileSystemWatchEvent,
  type FileSystemWatchOptions,
  type FileSystemWatchSubscription,
  type FileSystemWriteOptions,
  type FsErrorCode,
  type FsOperation,
  type WorkspacePath,
} from '@bendyline/docblocks/filesystem';
import {
  ELECTRON_FILE_SYSTEM_V2_CAPABILITIES,
  FILE_SYSTEM_DIRECTORY_LIMITS,
  FILE_SYSTEM_ENUMERATION_LIMITS,
  FILE_SYSTEM_TRANSFER_LIMITS,
  HOST_WIRE_LIMITS,
} from '@bendyline/docblocks/host';

import {
  atomicWriteBinary,
  atomicWriteStream,
  publishFileExclusive,
  withFileMutationLocks,
} from './file-commit.js';
import { WorkspaceRootError, getWorkspaceRoots, type WorkspaceRoots } from './workspace-roots.js';
import {
  acquireWorkspaceWatcher,
  type WorkspaceWatcherEvent,
  type WorkspaceWatcherHandle,
} from './workspace-watchers.js';

interface ScannedEntry {
  readonly root: FileSystemSnapshotEntry;
  readonly entries: FileSystemSnapshotEntry[];
}

interface ScannedFile extends ScannedEntry {
  readonly root: FileSystemSnapshotFile;
}

/** Wait allowance shared by every transient-read retry within one operation. */
interface ReadRetryBudget {
  remainingMs: number;
}

interface ScanBudget {
  entries: number;
  bytes: number;
  readonly readRetry: ReadRetryBudget;
}

interface NodeWatcher {
  readonly listener: (event: FileSystemWatchEvent) => void;
  readonly onError: FileSystemWatchOptions['onError'];
}

interface EchoRule {
  readonly path: WorkspacePath;
  readonly recursive: boolean;
  readonly expected: 'present' | 'absent';
}

interface EchoBatch {
  readonly rules: readonly EchoRule[];
  readonly expectedEntries: Map<WorkspacePath, FileSystemEntrySnapshot>;
  readonly invalidatedPaths: Set<WorkspacePath>;
  readonly ready: Promise<void>;
  resolveReady(): void;
  state: 'pending' | 'settled' | 'cancelled';
  expiresAt: number;
}

interface WatchSession {
  state: 'opening' | 'open' | 'closing' | 'closed';
  handle: WorkspaceWatcherHandle | null;
  ready: Promise<void>;
  closePromise: Promise<void> | null;
  removeEventListener: (() => void) | null;
  removeErrorListener: (() => void) | null;
}

/** Minimal descriptor API injected by tests without replacing global node:fs methods. */
export interface NodeWorkspaceReadableFile {
  stat(): Promise<BigIntStats>;
  readFile(): Promise<Uint8Array>;
  /** Hash the descriptor payload without materializing the complete file. */
  hashFile?(): Promise<{ readonly digest: string; readonly byteLength: number }>;
  close(): Promise<void>;
}

export interface NodeWorkspaceFileSystemV2Options {
  readonly acquireWatcher?: (rootPath: string) => WorkspaceWatcherHandle;
  /** Injectable descriptor opener for deterministic read-consistency and I/O tests. */
  readonly openReadableFile?: (absolutePath: string) => Promise<NodeWorkspaceReadableFile>;
  /** Optional lower traversal ceiling; always clamped to the host wire limit. */
  readonly traversalEntryLimit?: number;
  /** Optional lower snapshot byte ceiling; always clamped to the host wire limit. */
  readonly snapshotByteLimit?: number;
  /** Injectable cloud-placeholder test; defaults to `isOnlineOnlyFile`. */
  readonly isOnlineOnly?: (stat: BigIntStats) => boolean;
  /** Injectable wall clock in milliseconds, for the settled-metadata rule; defaults to `Date.now`. */
  readonly now?: () => number;
}

interface RememberedContentDigest {
  /** `stableMetadataIdentity` of the descriptor observation that was hashed. */
  readonly identity: string;
  readonly digest: string;
  /** The file's times were a second old when it was hashed (`SETTLED_METADATA_AGE_NS`). */
  readonly settled: boolean;
}

type PendingWatchEvent =
  | Omit<FileSystemEntryWatchEvent, 'sequence' | 'origin'>
  | Omit<FileSystemOverflowWatchEvent, 'sequence' | 'origin'>;

const CAPABILITIES: FileSystemProviderCapabilities = ELECTRON_FILE_SYSTEM_V2_CAPABILITIES;
const LOCAL_ECHO_WINDOW_MS = 1_000;
const MAX_STABLE_READ_ATTEMPTS = 3;
/**
 * Node codes for a file another program briefly holds. Windows Cloud Files
 * errors (OneDrive mid-sync or mid-hydration) have no libuv mapping and
 * surface as UNKNOWN; sharing and lock violations surface as EBUSY.
 */
const TRANSIENT_READ_ERROR_CODES: ReadonlySet<string> = new Set(['UNKNOWN', 'EBUSY']);
const TRANSIENT_READ_RETRY_DELAYS_MS = Object.freeze([50, 150, 400] as const);
/**
 * Total retry wait one operation may spend. Listings hold the root lock, so a
 * folder of persistently unreadable files must not stall writes per file.
 */
const TRANSIENT_READ_RETRY_BUDGET_MS = 1_000;
/** Failures for which a listing or watch scan keeps the file, flagged with a readIssue. */
const LISTABLE_READ_ISSUE_CODES: ReadonlySet<FsErrorCode> = new Set([
  'io',
  'unavailable',
  'busy',
  'permission-denied',
]);
/** Remembered file digests; the oldest is evicted first (~200 bytes each). */
const MAX_REMEMBERED_CONTENT_DIGESTS = 50_000;
/**
 * How far in the past a file's times must be before their digest is trusted.
 * File systems stamp writes from a clock that can trail the real one by a
 * timer tick or more (Windows often leaves ctime and mtime unmoved when a
 * write lands just after the last one), so a write right after an
 * observation can reproduce its metadata identity exactly. Git calls such an
 * entry "racily clean" and rechecks it; this provider rehashes it, unless it
 * is a cloud placeholder that only a download could reread.
 */
const SETTLED_METADATA_AGE_NS = 1_000_000_000n;
/**
 * Cloud-placeholder downloads in flight across every workspace. Each holds a
 * libuv thread for as long as the network takes, so a document full of
 * online-only media must not claim the whole pool. Large files have their own
 * lane, so a document or an image never queues behind a video.
 */
const MAX_CONCURRENT_LARGE_ONLINE_ONLY_DOWNLOADS = 2;
const MAX_CONCURRENT_SMALL_ONLINE_ONLY_DOWNLOADS = 4;
const LARGE_ONLINE_ONLY_DOWNLOAD_BYTES = 8n * 1024n * 1024n;
/**
 * Operations that observe a cloud placeholder without needing its bytes. A
 * stat, a listing, and the remove or move that follows them agree on the
 * placeholder's version without downloading it. Writes still compare content.
 */
const PLACEHOLDER_METADATA_OPERATIONS: ReadonlySet<FsOperation> = new Set<FsOperation>([
  'stat',
  'list',
  'watch',
  'remove',
  'move',
]);

/**
 * A file a cloud sync client (OneDrive, iCloud Drive, Dropbox) keeps online
 * until something reads it. macOS reports these "dataless" files with no
 * allocated blocks, and any read blocks until the whole file has downloaded.
 * Node exposes no equivalent signal for Windows placeholders, so this is
 * macOS-only. A fully sparse local file also matches, which is harmless: it
 * is still listed and read, just not hashed while browsing.
 */
export function isOnlineOnlyFile(
  stat: BigIntStats,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'darwin' && stat.isFile() && stat.size > 0n && stat.blocks === 0n;
}

/**
 * Run at most `limit` tasks at once. Waiting tasks start in arrival order,
 * except urgent ones, which go to the front of the queue, newest first.
 */
export function createConcurrencyLimit(
  limit: number,
): <T>(task: () => Promise<T>, urgent?: boolean) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task, urgent = false) => {
    if (active < limit) active += 1;
    else {
      await new Promise<void>((resolve) =>
        urgent ? waiting.unshift(resolve) : waiting.push(resolve),
      );
    }
    try {
      return await task();
    } finally {
      // Hand the slot straight to the next waiter, or release it.
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

const limitLargeOnlineOnlyDownload = createConcurrencyLimit(
  MAX_CONCURRENT_LARGE_ONLINE_ONLY_DOWNLOADS,
);
const limitSmallOnlineOnlyDownload = createConcurrencyLimit(
  MAX_CONCURRENT_SMALL_ONLINE_ONLY_DOWNLOADS,
);

/**
 * Correctness-first Node implementation used behind Electron IPC.
 *
 * Every renderer path is parsed as a canonical WorkspacePath and then passes
 * the physical workspace-root resolver. All local mutations share the same
 * root lock as the v1 IPC handlers. Conditional versions are stable opaque
 * identities derived from file contents, so a same-size external edit with
 * restored timestamps cannot bypass optimistic concurrency. Each digest is
 * remembered against the file's full metadata identity (device, inode, size,
 * mtime, ctime): repeat observations of an unchanged file skip the streaming
 * read, while any write moves ctime, which utimes cannot restore, and forces a
 * fresh hash. A digest taken before those times were a second old is trusted
 * only for a cloud placeholder, which cannot be reread without a download,
 * since a write right after an observation can land on the same timestamps.
 * External watch events also drop the remembered digest. Payload
 * bytes returned by readFile/snapshot remain coupled to
 * one stable descriptor observation. Directory versions track native metadata
 * and descendant changes observed by this provider; shallow browsing does not
 * hash an entire collapsed subtree. Stats, listings, removes and moves never
 * hash a cloud placeholder (`isOnlineOnlyFile`), which would download it;
 * explicit reads download one before taking the root lock, so the wait never
 * blocks the rest of the workspace.
 */
export class NodeWorkspaceFileSystemV2 implements FileSystemProviderV2 {
  public readonly id: string;
  public readonly label: string;
  public readonly capabilities = CAPABILITIES;

  private readonly rootPath: string;
  private readonly rootAbs: string;
  private readonly roots: WorkspaceRoots;
  private readonly watchers = new Set<NodeWatcher>();
  private readonly subscriptions = new Set<FileSystemWatchSubscription>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly knownEntries = new Map<WorkspacePath, FileSystemEntrySnapshot>();
  private readonly observedVersions = new Map<WorkspacePath, string>();
  private readonly directoryEpochs = new Map<WorkspacePath, number>();
  private readonly contentDigests = new Map<WorkspacePath, RememberedContentDigest>();
  private readonly echoBatches: EchoBatch[] = [];
  private readonly acquireWatcher: (rootPath: string) => WorkspaceWatcherHandle;
  private readonly openReadableFile: (absolutePath: string) => Promise<NodeWorkspaceReadableFile>;
  private readonly isOnlineOnly: (stat: BigIntStats) => boolean;
  private readonly now: () => number;
  private readonly traversalEntryLimit: number;
  private readonly snapshotByteLimit: number;
  private watchSession: WatchSession | null = null;
  private externalEventTail: Promise<void> = Promise.resolve();
  private eventSequence = 0;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  public constructor(
    id: string,
    label: string,
    rootPath: string,
    roots: WorkspaceRoots = getWorkspaceRoots(),
    options: NodeWorkspaceFileSystemV2Options = {},
  ) {
    this.id = id;
    this.label = label;
    this.rootPath = rootPath;
    this.roots = roots;
    this.acquireWatcher = options.acquireWatcher ?? acquireWorkspaceWatcher;
    this.openReadableFile = options.openReadableFile ?? openNodeReadableFile;
    this.isOnlineOnly = options.isOnlineOnly ?? ((stat) => isOnlineOnlyFile(stat));
    this.now = options.now ?? Date.now;
    this.traversalEntryLimit = boundedProviderLimit(
      options.traversalEntryLimit,
      HOST_WIRE_LIMITS.arrayEntries,
      'traversal entry',
    );
    this.snapshotByteLimit = boundedProviderLimit(
      options.snapshotByteLimit,
      HOST_WIRE_LIMITS.binaryBytes,
      'snapshot byte',
    );
    try {
      this.rootAbs = roots.resolve(rootPath, '');
    } catch (error: unknown) {
      if (error instanceof WorkspaceRootError) {
        throw translateWorkspaceRootError(error, 'stat', WORKSPACE_ROOT, null);
      }
      throw error;
    }
  }

  /** Validate the registered physical root before exposing this instance. */
  public async initialize(): Promise<void> {
    await this.execute('stat', WORKSPACE_ROOT, null, async () => {
      const root = await this.roots.resolvePhysical(this.rootPath, '');
      const stat = await fs.stat(root);
      if (!stat.isDirectory()) {
        throw new FsError('type-mismatch', 'Workspace root is not a directory.', {
          operation: 'stat',
          path: WORKSPACE_ROOT,
        });
      }
    });
  }

  public async stat(path: WorkspacePath): Promise<FileSystemEntrySnapshot | null> {
    const canonical = this.canonical(path);
    return this.execute('stat', canonical, null, async () => {
      const scanned = await this.tryScanEntry(canonical, false, 'stat');
      if (!scanned) return null;
      this.remember(scanned.entries);
      return withoutData(scanned.root);
    });
  }

  public async readFile(path: WorkspacePath): Promise<FileSystemFileRead | null> {
    const canonical = this.canonical(path);
    await this.downloadIfOnlineOnly(canonical);
    return this.execute('read', canonical, null, async () => {
      const scanned = await this.tryReadStableFile(canonical, 'read');
      if (!scanned) return null;
      this.remember(scanned.entries);
      return Object.freeze({
        entry: withoutData(scanned.root) as FileSystemFileSnapshot,
        data: scanned.root.data.slice(0),
      });
    });
  }

  public async readDirectory(path: WorkspacePath): Promise<readonly FileSystemEntrySnapshot[]> {
    const canonical = this.canonical(path);
    return this.execute('list', canonical, null, async () => {
      const kind = await this.nativeKind(canonical, 'list');
      if (kind === null) throw this.error('not-found', 'list', canonical, 'Directory not found.');
      if (kind !== 'directory') {
        throw this.error('type-mismatch', 'list', canonical, 'Expected a directory, found a file.');
      }

      const abs = await this.resolveRead(canonical, 'list');
      const children = await fs.readdir(abs, { withFileTypes: true });
      if (children.length > FILE_SYSTEM_DIRECTORY_LIMITS.entries) {
        throw this.error(
          'quota-exceeded',
          'list',
          canonical,
          'Directory exceeds the host entry limit.',
        );
      }
      const snapshots: FileSystemEntrySnapshot[] = [];
      const readRetry = newReadRetryBudget();
      for (const child of children) {
        const childPath = workspacePathJoin(canonical, child.name);
        const scanned = await this.scanEntry(childPath, false, new Set(), 'list', {
          entries: 0,
          bytes: 0,
          readRetry,
        });
        this.remember(scanned.entries);
        snapshots.push(withoutData(scanned.root));
      }
      snapshots.sort(compareSnapshots);
      return Object.freeze(snapshots);
    });
  }

  /**
   * Metadata-only recursive listing (`FileSystemProviderV2.enumerate`). It
   * never opens a file, so it neither hashes content nor downloads an
   * online-only placeholder. Each folder is read under the root lock on its
   * own, so a long listing holds a save up for one directory read at most.
   */
  public async *enumerate(
    path: WorkspacePath,
    options: FileSystemEnumerateOptions = {},
  ): AsyncGenerator<FileSystemEnumerationPage> {
    const root = this.canonical(path);
    const pageSize = FILE_SYSTEM_ENUMERATION_LIMITS.pageEntries;
    const queue: WorkspacePath[] = [root];
    const visited = new Set<string>();
    const entries: FileSystemEntrySnapshot[] = [];
    const unreadable: WorkspacePath[] = [];
    let total = 0;
    let yielded = false;
    while (queue.length > 0) {
      options.signal?.throwIfAborted();
      const folder = queue.shift()!;
      let listed: MetadataListing;
      try {
        listed = await this.execute('list', folder, null, () =>
          this.listMetadata(folder, folder === root, visited),
        );
      } catch (error: unknown) {
        if (folder === root) throw error;
        // Gone since its parent was read, or outside the workspace: not "unreadable".
        const code = error instanceof FsError ? error.code : null;
        if (!ENUMERATION_SKIPPED_CODES.has(code)) unreadable.push(folder);
        continue;
      }
      total += listed.entries.length;
      if (total > ENUMERATION_ENTRY_LIMIT) {
        throw this.error('quota-exceeded', 'list', root, 'Folder listing exceeds the entry limit.');
      }
      entries.push(...listed.entries);
      queue.push(...listed.descend);
      while (entries.length + unreadable.length >= pageSize) {
        const folders = unreadable.splice(0, pageSize);
        yield { entries: entries.splice(0, pageSize - folders.length), unreadable: folders };
        yielded = true;
      }
    }
    if (entries.length > 0 || unreadable.length > 0 || !yielded) {
      yield { entries: entries.splice(0), unreadable: unreadable.splice(0) };
    }
  }

  /**
   * What a watch session compares before and after its watcher starts: the
   * metadata identity of every entry it would report, from a walk that never
   * opens a file. Hashing here read the whole workspace on every launch and
   * stopped at the renderer's 10,000-entry wire limit, though none of it
   * crosses the wire; this walk is bounded like `enumerate` instead. Unlike
   * `enumerate`, it enters companion folders too, whose changes are reported.
   */
  private async watchBaseline(): Promise<Map<WorkspacePath, string>> {
    const identities = new Map<WorkspacePath, string>();
    const queue: WorkspacePath[] = [WORKSPACE_ROOT];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const folder = queue.shift()!;
      let abs: string;
      let children: Dirent[];
      try {
        abs = await this.resolveRead(folder, 'watch');
        const real = await fs.realpath(abs);
        if (visited.has(real)) continue;
        visited.add(real);
        children = await fs.readdir(abs, { withFileTypes: true });
      } catch (error: unknown) {
        if (folder === WORKSPACE_ROOT) throw error;
        // Gone or unreadable now; a change to that is still a change.
        identities.set(folder, 'unreadable');
        continue;
      }
      const observed = await Promise.all(
        children
          .filter((child) => !isIgnoredWorkspaceEntryName(child.name))
          .map(async (child) => {
            const childPath = workspacePathJoin(folder, child.name);
            try {
              // A link is followed only where it stays inside the workspace.
              const target = child.isSymbolicLink()
                ? await this.roots.resolvePhysical(this.rootPath, childPath)
                : path.join(abs, child.name);
              return { childPath, stat: await fs.stat(target, { bigint: true }) };
            } catch {
              return null; // Vanished, outside the workspace, or an unusable name.
            }
          }),
      );
      for (const entry of observed) {
        if (!entry || (!entry.stat.isFile() && !entry.stat.isDirectory())) continue;
        identities.set(entry.childPath, versionForMetadata(entry.stat));
        if (entry.stat.isDirectory()) queue.push(entry.childPath);
      }
      if (identities.size > ENUMERATION_ENTRY_LIMIT) {
        throw this.error(
          'quota-exceeded',
          'watch',
          WORKSPACE_ROOT,
          'The workspace is too large to watch.',
        );
      }
    }
    return identities;
  }

  /** One folder's children from metadata, and the folders to enter next. */
  private async listMetadata(
    folder: WorkspacePath,
    isRoot: boolean,
    visited: Set<string>,
  ): Promise<MetadataListing> {
    if (isRoot) {
      const kind = await this.nativeKind(folder, 'list');
      if (kind === null) throw this.error('not-found', 'list', folder, 'Directory not found.');
      if (kind !== 'directory') {
        throw this.error('type-mismatch', 'list', folder, 'Expected a directory, found a file.');
      }
    }
    const abs = await this.resolveRead(folder, 'list');
    // A symbolic link back to a folder already listed would never end.
    const real = await fs.realpath(abs);
    if (visited.has(real)) return { entries: [], descend: [] };
    visited.add(real);
    const children = (await fs.readdir(abs, { withFileTypes: true }))
      .filter((child) => isEnumeratedWorkspaceEntryName(child.name))
      .sort((left, right) => compareText(left.name, right.name));
    const observed = await Promise.all(
      children.map(async (child): Promise<FileSystemEntrySnapshot | null> => {
        let childPath: WorkspacePath;
        let stat: BigIntStats;
        try {
          childPath = workspacePathJoin(folder, child.name);
          // A link is followed only where it stays inside the workspace.
          const target = child.isSymbolicLink()
            ? await this.roots.resolvePhysical(this.rootPath, childPath)
            : path.join(abs, child.name);
          stat = await fs.stat(target, { bigint: true });
        } catch {
          return null; // Vanished, outside the workspace, or an unusable name.
        }
        const common = {
          path: childPath,
          name: child.name,
          version: versionForMetadata(stat),
          lastModified: stat.mtime.toISOString(),
        };
        if (stat.isDirectory()) return { kind: 'directory', size: null, ...common };
        if (!stat.isFile()) return null;
        return {
          kind: 'file',
          size: Number(stat.size),
          ...common,
          ...(this.isOnlineOnly(stat) ? { onlineOnly: true as const } : {}),
        };
      }),
    );
    const entries = observed.filter((entry): entry is FileSystemEntrySnapshot => entry !== null);
    const descend = entries
      .filter(
        (entry) =>
          entry.kind === 'directory' &&
          !isCompanionDirectoryName(entry.name) &&
          entry.name !== SQUISQ_RUNTIME_DIRECTORY_NAME &&
          // Listed so a folder's settings can be found; its contents are not walked.
          entry.name !== WORKSPACE_METADATA_DIRECTORY_NAME,
      )
      .map((entry) => entry.path);
    return { entries, descend };
  }

  /** Capture a stable large file into a main-owned spool with bounded memory. */
  public readTo(
    path: WorkspacePath,
    sink: (chunks: AsyncIterable<Uint8Array>) => Promise<void>,
  ): Promise<FileSystemFileSnapshot | null> {
    const canonical = this.canonical(path);
    return this.downloadIfOnlineOnly(canonical).then(() => this.readToLocked(canonical, sink));
  }

  private readToLocked(
    canonical: WorkspacePath,
    sink: (chunks: AsyncIterable<Uint8Array>) => Promise<void>,
  ): Promise<FileSystemFileSnapshot | null> {
    return this.execute('read', canonical, null, async () => {
      const kind = await this.nativeKind(canonical, 'read');
      if (kind === null) return null;
      if (kind !== 'file') throw this.error('type-mismatch', 'read', canonical, 'Expected a file.');
      for (let attempt = 0; attempt < MAX_STABLE_READ_ATTEMPTS; attempt += 1) {
        const abs = await this.resolveRead(canonical, 'read');
        const handle = await fs.open(abs, 'r');
        try {
          const before = await handle.stat({ bigint: true });
          if (!before.isFile())
            throw this.error('type-mismatch', 'read', canonical, 'Expected a file.');
          if (before.size > BigInt(FILE_SYSTEM_TRANSFER_LIMITS.fileBytes)) {
            throw this.error(
              'quota-exceeded',
              'read',
              canonical,
              'File exceeds the 1 GiB desktop file limit.',
            );
          }
          const hash = createHash('sha256');
          let size = 0;
          async function* chunks() {
            const bytes = Buffer.allocUnsafe(FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes);
            while (size < Number(before.size)) {
              const { bytesRead } = await handle.read(
                bytes,
                0,
                Math.min(bytes.byteLength, Number(before.size) - size),
                size,
              );
              if (bytesRead === 0) break;
              size += bytesRead;
              const chunk = bytes.subarray(0, bytesRead);
              hash.update(chunk);
              yield chunk;
            }
          }
          await sink(chunks());
          const after = await handle.stat({ bigint: true });
          const pathAfter = await statNodeReadableFile(await this.resolveRead(canonical, 'read'));
          if (
            sameFileMetadata(before, after) &&
            sameFileMetadata(after, pathAfter) &&
            after.size === BigInt(size)
          ) {
            const digest = hash.digest('hex');
            this.rememberContentDigest(canonical, after, digest);
            const scanned = scannedFile(canonical, after, null, 'read', digest);
            this.remember(scanned.entries);
            return withoutData(scanned.root) as FileSystemFileSnapshot;
          }
        } finally {
          await handle.close();
        }
      }
      throw this.error('busy', 'read', canonical, 'File kept changing while it was read.');
    });
  }

  public async writeFile(
    path: WorkspacePath,
    data: ArrayBuffer | Uint8Array,
    options: FileSystemWriteOptions = {},
  ): Promise<FileSystemFileSnapshot> {
    const canonical = this.canonicalNonRoot(path, 'write');
    if (data.byteLength > FILE_SYSTEM_TRANSFER_LIMITS.fileBytes) {
      throw this.error(
        'quota-exceeded',
        'write',
        canonical,
        'File exceeds the 1 GiB desktop file limit.',
      );
    }
    const bytes = copyBytes(data);
    return this.writeUsing(canonical, options, (abs, exclusive) =>
      atomicWriteBinary(abs, bytes, exclusive),
    );
  }

  /** Main-owned spool input, never a renderer-supplied native path. */
  public async writeStream(
    path: WorkspacePath,
    chunks: AsyncIterable<Uint8Array>,
    byteLength: number,
    options: FileSystemWriteOptions = {},
  ): Promise<FileSystemFileSnapshot> {
    const canonical = this.canonicalNonRoot(path, 'write');
    if (
      !Number.isSafeInteger(byteLength) ||
      byteLength < 0 ||
      byteLength > FILE_SYSTEM_TRANSFER_LIMITS.fileBytes
    ) {
      throw this.error(
        'quota-exceeded',
        'write',
        canonical,
        'File exceeds the 1 GiB desktop file limit.',
      );
    }
    return this.writeUsing(canonical, options, (abs, exclusive) =>
      atomicWriteStream(abs, chunks, byteLength, exclusive),
    );
  }

  private writeUsing(
    canonical: WorkspacePath,
    options: FileSystemWriteOptions,
    write: (abs: string, exclusive: boolean) => Promise<void>,
  ): Promise<FileSystemFileSnapshot> {
    return this.mutate('write', canonical, null, async () => {
      const mode = options.mode ?? 'upsert';
      if (mode !== 'upsert' && mode !== 'create' && mode !== 'replace') {
        throw this.error('invalid-path', 'write', canonical, 'Invalid write mode.');
      }

      const existing = await this.tryScanEntry(canonical, false, 'write');
      if (existing?.root.kind === 'directory') {
        throw this.error(
          'type-mismatch',
          'write',
          canonical,
          'Cannot replace a directory with a file.',
        );
      }
      if (mode === 'create' && existing) {
        throw this.error('already-exists', 'write', canonical, 'File already exists.');
      }
      if (mode === 'replace' && !existing) {
        throw this.error('not-found', 'write', canonical, 'File does not exist.');
      }
      this.assertExpectedVersion(existing?.root, options.expectedVersion, 'write', canonical);

      const missingParents = await this.planParents(
        canonical,
        options.createParents ?? false,
        'write',
      );
      const echo = this.beginEchoBatch(
        [...missingParents, canonical].map((itemPath) => ({
          path: itemPath,
          recursive: false,
          expected: 'present' as const,
        })),
      );
      try {
        await this.createDirectories(missingParents);
        const abs = await this.resolveMutation(canonical, 'write');
        await write(abs, mode === 'create' || options.expectedVersion === null);
        await this.assertMutationTarget(canonical, 'write', abs);

        const scanned = await this.scanEntry(canonical, false, new Set(), 'write');
        this.remember(scanned.entries);
        await this.emitCreatedDirectories(missingParents, 'write');
        this.settleEchoBatch(echo);
        this.emit({
          type: existing ? 'modified' : 'created',
          kind: 'file',
          path: canonical,
          destinationPath: null,
          version: scanned.root.version,
          previousVersion: existing?.root.version ?? null,
        });
        return withoutData(scanned.root) as FileSystemFileSnapshot;
      } catch (error: unknown) {
        this.cancelEchoBatch(echo);
        throw error;
      }
    });
  }

  public async createDirectory(
    path: WorkspacePath,
    options: FileSystemCreateDirectoryOptions = {},
  ): Promise<FileSystemDirectorySnapshot> {
    const canonical = this.canonical(path);
    return this.mutate('create-directory', canonical, null, async () => {
      const mode = options.mode ?? 'ensure';
      if (mode !== 'ensure' && mode !== 'create') {
        throw this.error('invalid-path', 'create-directory', canonical, 'Invalid directory mode.');
      }
      const existing = await this.tryScanEntry(canonical, false, 'create-directory');
      if (existing) {
        if (existing.root.kind !== 'directory') {
          throw this.error(
            'type-mismatch',
            'create-directory',
            canonical,
            'Cannot replace a file with a directory.',
          );
        }
        if (mode === 'create') {
          throw this.error(
            'already-exists',
            'create-directory',
            canonical,
            'Directory already exists.',
          );
        }
        return withoutData(existing.root) as FileSystemDirectorySnapshot;
      }

      const missingParents = await this.planParents(
        canonical,
        options.createParents ?? false,
        'create-directory',
      );
      const created = [...missingParents, canonical];
      const echo = this.beginEchoBatch(
        created.map((itemPath) => ({
          path: itemPath,
          recursive: false,
          expected: 'present' as const,
        })),
      );
      try {
        await this.createDirectories(created);
        const scanned = await this.scanEntry(canonical, false, new Set(), 'create-directory');
        this.remember(scanned.entries);
        await this.emitCreatedDirectories(created, 'create-directory');
        this.settleEchoBatch(echo);
        return withoutData(scanned.root) as FileSystemDirectorySnapshot;
      } catch (error: unknown) {
        this.cancelEchoBatch(echo);
        throw error;
      }
    });
  }

  public async remove(
    path: WorkspacePath,
    options: FileSystemRemoveOptions = {},
  ): Promise<FileSystemRemoveResult> {
    const canonical = this.canonicalNonRoot(path, 'remove');
    return this.mutate('remove', canonical, null, async () => {
      const existing = await this.tryScanEntry(canonical, false, 'remove');
      if (!existing) {
        if ((options.missing ?? 'error') === 'ignore') {
          return Object.freeze({
            removed: false,
            version: parseFileSystemVersion(`observation:${randomUUID()}`),
          });
        }
        throw this.error('not-found', 'remove', canonical, 'Entry does not exist.');
      }
      this.assertExpectedVersion(existing.root, options.expectedVersion, 'remove', canonical);
      if (existing.root.kind === 'directory' && !options.recursive) {
        const abs = await this.resolveRead(canonical, 'remove');
        if ((await fs.readdir(abs)).length > 0) {
          throw this.error('not-empty', 'remove', canonical, 'Directory is not empty.');
        }
      }

      const echo = this.beginEchoBatch([
        {
          path: canonical,
          recursive: existing.root.kind === 'directory',
          expected: 'absent',
        },
      ]);
      try {
        const abs = await this.resolveMutation(canonical, 'remove');
        // Reserve the acknowledgement before deletion. Its opaque tree token
        // denotes this mutation without a fallible scan of unrelated paths.
        const version = parseFileSystemVersion(`mutation:${randomUUID()}`);
        if (existing.root.kind === 'file') {
          await fs.unlink(abs);
        } else if (options.recursive) {
          await fs.rm(abs, { recursive: true, force: false });
        } else {
          await fs.rmdir(abs);
        }
        this.forget(canonical, existing.root.kind === 'directory');
        this.settleEchoBatch(echo);
        this.emit({
          type: 'removed',
          kind: existing.root.kind,
          path: canonical,
          destinationPath: null,
          version: null,
          previousVersion: existing.root.version,
        });
        return Object.freeze({ removed: true, version });
      } catch (error: unknown) {
        this.cancelEchoBatch(echo);
        throw error;
      }
    });
  }

  public async move(
    oldPath: WorkspacePath,
    newPath: WorkspacePath,
    options: FileSystemMoveOptions = {},
  ): Promise<FileSystemEntrySnapshot> {
    const sourcePath = this.canonicalNonRoot(oldPath, 'move');
    const destinationPath = this.canonicalNonRoot(newPath, 'move');
    return this.mutate('move', sourcePath, destinationPath, async () => {
      const source = await this.tryScanEntry(sourcePath, false, 'move');
      if (!source) throw this.error('not-found', 'move', sourcePath, 'Source does not exist.');
      this.assertExpectedVersion(source.root, options.expectedVersion, 'move', sourcePath);
      if (sourcePath === destinationPath) return withoutData(source.root);
      if (
        source.root.kind === 'directory' &&
        workspacePathContains(sourcePath, destinationPath, false)
      ) {
        throw new FsError('invalid-path', 'Cannot move a directory into itself.', {
          operation: 'move',
          path: sourcePath,
          destinationPath,
        });
      }
      if (await this.tryScanEntry(destinationPath, false, 'move')) {
        throw new FsError('already-exists', 'Destination already exists.', {
          operation: 'move',
          path: sourcePath,
          destinationPath,
        });
      }

      const missingParents = await this.planParents(
        destinationPath,
        options.createParents ?? false,
        'move',
      );
      const echo = this.beginEchoBatch([
        ...missingParents.map((itemPath) => ({
          path: itemPath,
          recursive: false,
          expected: 'present' as const,
        })),
        {
          path: sourcePath,
          recursive: source.root.kind === 'directory',
          expected: 'absent',
        },
        {
          path: destinationPath,
          recursive: source.root.kind === 'directory',
          expected: 'present',
        },
      ]);
      try {
        await this.createDirectories(missingParents);
        try {
          const sourceAbs = await this.resolveMutation(sourcePath, 'move');
          const destinationAbs = await this.resolveMutation(destinationPath, 'move');
          await this.moveExclusive(sourcePath, destinationPath, source, sourceAbs, destinationAbs);
          await this.assertMutationTarget(destinationPath, 'move', destinationAbs);
        } catch (error: unknown) {
          await this.rollbackDirectories(missingParents);
          throw error;
        }

        this.forget(sourcePath, source.root.kind === 'directory');
        const moved = await this.scanEntry(destinationPath, false, new Set(), 'move');
        this.remember(moved.entries);
        await this.emitCreatedDirectories(missingParents, 'move');
        this.settleEchoBatch(echo);
        this.emit({
          type: 'moved',
          kind: source.root.kind,
          path: sourcePath,
          destinationPath,
          version: moved.root.version,
          previousVersion: source.root.version,
        });
        return withoutData(moved.root);
      } catch (error: unknown) {
        this.cancelEchoBatch(echo);
        throw error;
      }
    });
  }

  public async snapshot(): Promise<FileSystemSnapshot> {
    return this.mutate('snapshot', WORKSPACE_ROOT, null, async () => this.scanSnapshot());
  }

  public watch(
    listener: (event: FileSystemWatchEvent) => void,
    options: FileSystemWatchOptions = {},
  ): FileSystemWatchSubscription {
    this.assertOpen('watch');
    const watcher: NodeWatcher = { listener, onError: options.onError };
    this.watchers.add(watcher);
    let closed = false;
    let closePromise: Promise<void> | null = null;
    const ready = this.ensureWatchSession();
    const subscription: FileSystemWatchSubscription = {
      get closed() {
        return closed;
      },
      ready,
      dispose: () => {
        if (closePromise) return closePromise;
        closed = true;
        this.watchers.delete(watcher);
        this.subscriptions.delete(subscription);
        closePromise = this.watchers.size === 0 ? this.closeWatchSession() : Promise.resolve();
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
      await this.closeWatchSession();
      this.knownEntries.clear();
      this.observedVersions.clear();
      this.directoryEpochs.clear();
      this.contentDigests.clear();
    })();
    return this.disposePromise;
  }

  private canonical(value: WorkspacePath): WorkspacePath {
    return parseWorkspacePath(String(value));
  }

  private canonicalNonRoot(value: WorkspacePath, operation: FsOperation): WorkspacePath {
    const canonical = this.canonical(value);
    if (!canonical) {
      throw this.error('invalid-path', operation, canonical, 'Workspace root cannot be mutated.');
    }
    return canonical;
  }

  private execute<T>(
    operation: FsOperation,
    itemPath: WorkspacePath | null,
    destinationPath: WorkspacePath | null,
    work: () => Promise<T>,
  ): Promise<T> {
    this.assertOpen(operation);
    const promise = (async () => {
      try {
        return await (operation === 'stat' || operation === 'read' || operation === 'list'
          ? withFileMutationLocks([this.rootAbs], work)
          : work());
      } catch (error: unknown) {
        throw this.translateError(error, operation, itemPath, destinationPath);
      }
    })();
    this.inFlight.add(promise);
    void promise.then(
      () => this.inFlight.delete(promise),
      () => this.inFlight.delete(promise),
    );
    return promise;
  }

  /**
   * Download a cloud placeholder before a read takes the root lock. The
   * download lasts as long as the network does, and every other read,
   * listing and save in the workspace waits on that lock. Reading never
   * changes the file, so warming it unlocked is safe; the locked read that
   * follows then reads local bytes.
   *
   * A download that fails on I/O is reported here as `unavailable`: the file
   * is there but its sync client could not supply the bytes (on macOS the
   * read fails with ETIMEDOUT at once when OneDrive is not running). Reading
   * it again under the lock would only ask the client a second time. A file
   * that is missing or refused is left for the locked read to report.
   */
  private async downloadIfOnlineOnly(itemPath: WorkspacePath): Promise<void> {
    if (this.disposed) return;
    let abs: string;
    let stat: BigIntStats;
    try {
      abs = await this.resolveRead(itemPath, 'read');
      stat = await fs.stat(abs, { bigint: true });
    } catch {
      return;
    }
    if (!this.isOnlineOnly(stat)) return;
    const limit =
      stat.size > LARGE_ONLINE_ONLY_DOWNLOAD_BYTES
        ? limitLargeOnlineOnlyDownload
        : limitSmallOnlineOnlyDownload;
    try {
      await limit(
        async () => {
          const handle = await this.openReadableFile(abs);
          try {
            // Stream through the bytes without keeping them.
            await (handle.hashFile ? handle.hashFile() : handle.readFile());
          } finally {
            await handle.close();
          }
        },
        // A document someone is opening goes ahead of media still waiting.
        isMarkdownFileName(workspacePathBasename(itemPath)),
      );
    } catch (error: unknown) {
      const translated = this.translateError(error, 'read', itemPath, null);
      if (translated.code !== 'io' && translated.code !== 'unavailable') return;
      throw this.error(
        'unavailable',
        'read',
        itemPath,
        `The sync client could not download this online-only file: ${translated.message}`,
      );
    }
  }

  private mutate<T>(
    operation: FsOperation,
    itemPath: WorkspacePath,
    destinationPath: WorkspacePath | null,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.execute(operation, itemPath, destinationPath, () =>
      withFileMutationLocks([this.rootAbs], work),
    );
  }

  private assertOpen(operation: FsOperation): void {
    if (!this.disposed) return;
    throw new FsError('disposed', 'Filesystem provider is disposed.', { operation });
  }

  private translateError(
    error: unknown,
    operation: FsOperation,
    itemPath: WorkspacePath | null,
    destinationPath: WorkspacePath | null,
  ): FsError {
    if (error instanceof FsError) return error;
    if (error instanceof WorkspaceRootError) {
      return translateWorkspaceRootError(error, operation, itemPath, destinationPath);
    }
    return fsErrorFromUnknown(error, {
      operation,
      path: itemPath ?? undefined,
      destinationPath: destinationPath ?? undefined,
    });
  }

  private error(
    code: ConstructorParameters<typeof FsError>[0],
    operation: FsOperation,
    itemPath: WorkspacePath,
    message: string,
  ): FsError {
    return new FsError(code, message, { operation, path: itemPath });
  }

  private async resolveRead(itemPath: WorkspacePath, operation: FsOperation): Promise<string> {
    try {
      return await this.roots.resolvePhysical(this.rootPath, itemPath);
    } catch (error: unknown) {
      throw this.translateError(error, operation, itemPath, null);
    }
  }

  private async resolveMutation(itemPath: WorkspacePath, operation: FsOperation): Promise<string> {
    try {
      return await this.roots.resolveMutation(this.rootPath, itemPath);
    } catch (error: unknown) {
      throw this.translateError(error, operation, itemPath, null);
    }
  }

  private async assertMutationTarget(
    itemPath: WorkspacePath,
    operation: FsOperation,
    expectedAbsolutePath: string,
  ): Promise<void> {
    const current = await this.resolveMutation(itemPath, operation);
    const normalize = (value: string): string => {
      const resolved = path.resolve(value);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    if (normalize(current) !== normalize(expectedAbsolutePath)) {
      throw this.error(
        'conflict',
        operation,
        itemPath,
        'Mutation target changed physical identity during the operation.',
      );
    }
  }

  private async nativeKind(
    itemPath: WorkspacePath,
    operation: FsOperation,
  ): Promise<'file' | 'directory' | null> {
    const abs = await this.resolveRead(itemPath, operation);
    try {
      const stat = await fs.stat(abs);
      if (stat.isFile()) return 'file';
      if (stat.isDirectory()) return 'directory';
      throw this.error('not-supported', operation, itemPath, 'Unsupported filesystem entry type.');
    } catch (error: unknown) {
      const translated = this.translateError(error, operation, itemPath, null);
      if (translated.code === 'not-found') return null;
      throw translated;
    }
  }

  private async tryScanEntry(
    itemPath: WorkspacePath,
    includeData: boolean,
    operation: FsOperation,
  ): Promise<ScannedEntry | null> {
    try {
      return await this.scanEntry(itemPath, includeData, new Set(), operation);
    } catch (error: unknown) {
      const translated = this.translateError(error, operation, itemPath, null);
      if (translated.code === 'not-found') return null;
      throw translated;
    }
  }

  private async tryReadStableFile(
    itemPath: WorkspacePath,
    operation: FsOperation,
  ): Promise<ScannedFile | null> {
    try {
      const kind = await this.nativeKind(itemPath, operation);
      if (kind === null) return null;
      if (kind !== 'file') {
        throw this.error(
          'type-mismatch',
          operation,
          itemPath,
          'Expected a file, found a directory.',
        );
      }
      return await this.readStableFile(itemPath, operation);
    } catch (error: unknown) {
      const translated = this.translateError(error, operation, itemPath, null);
      if (translated.code === 'not-found') return null;
      throw translated;
    }
  }

  /**
   * Run one stable read, waiting out errors raised while another program (a
   * sync client, an indexer) briefly holds the file. Waits draw on the
   * operation's shared allowance; every failure it throws names `itemPath`.
   */
  private async retryTransientRead<T>(
    itemPath: WorkspacePath,
    operation: FsOperation,
    readRetry: ReadRetryBudget,
    read: () => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await read();
      } catch (error: unknown) {
        if (!isTransientReadError(error)) {
          throw this.translateError(error, operation, itemPath, null);
        }
        const delay = TRANSIENT_READ_RETRY_DELAYS_MS[attempt];
        if (delay === undefined || delay > readRetry.remainingMs) {
          const translated = this.translateError(error, operation, itemPath, null);
          throw new FsError(
            translated.code,
            `The file is temporarily unavailable; another program, such as a sync client, may be using it (${translated.message}).`,
            { operation, path: itemPath, retryable: true },
          );
        }
        readRetry.remainingMs -= delay;
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  private readStableFile(
    itemPath: WorkspacePath,
    operation: FsOperation,
    budget?: ScanBudget,
  ): Promise<ScannedFile> {
    return this.retryTransientRead(
      itemPath,
      operation,
      budget?.readRetry ?? newReadRetryBudget(),
      () => this.readStableFileOnce(itemPath, operation, budget),
    );
  }

  /**
   * Couple returned bytes to one stable descriptor observation. A pathname can
   * be atomically replaced while its old descriptor is still readable, so the
   * post-read pathname stat must also match before the result is published.
   */
  private async readStableFileOnce(
    itemPath: WorkspacePath,
    operation: FsOperation,
    budget?: ScanBudget,
  ): Promise<ScannedFile> {
    for (let attempt = 1; attempt <= MAX_STABLE_READ_ATTEMPTS; attempt += 1) {
      const abs = await this.resolveRead(itemPath, operation);
      const handle = await this.openReadableFile(abs);
      let stable: ScannedFile | null = null;
      try {
        const before = await handle.stat();
        if (!before.isFile()) {
          throw this.error(
            'type-mismatch',
            operation,
            itemPath,
            'Expected a file, found a directory.',
          );
        }
        if (before.size > BigInt(HOST_WIRE_LIMITS.binaryBytes)) {
          throw this.error(
            'quota-exceeded',
            operation,
            itemPath,
            'File exceeds the host message size limit.',
          );
        }
        if (budget && budget.bytes + Number(before.size) > this.snapshotByteLimit) {
          throw this.error(
            'quota-exceeded',
            operation,
            itemPath,
            'Filesystem snapshot exceeds the host message size limit.',
          );
        }
        const data = copyBytes(await handle.readFile());
        const after = await handle.stat();
        const validatedAfter = await this.resolveRead(itemPath, operation);
        const pathAfter = await statNodeReadableFile(validatedAfter);
        if (
          sameFileMetadata(before, after) &&
          sameFileMetadata(after, pathAfter) &&
          after.size === BigInt(data.byteLength)
        ) {
          const digest = sha256Bytes(data);
          this.rememberContentDigest(itemPath, after, digest);
          stable = scannedFile(itemPath, after, data, operation, digest);
          if (budget) budget.bytes += data.byteLength;
        }
      } finally {
        await handle.close();
      }
      if (stable) return stable;
    }
    throw this.error('busy', operation, itemPath, 'File kept changing while it was being read.');
  }

  private statStableFile(
    itemPath: WorkspacePath,
    operation: FsOperation,
    readRetry: ReadRetryBudget,
  ): Promise<ScannedFile> {
    return this.retryTransientRead(itemPath, operation, readRetry, () =>
      this.statStableFileOnce(itemPath, operation),
    );
  }

  /**
   * Version a file for a browsing observation. Listings and watch scans keep a
   * file they cannot read right now (a sync client holding it, an ACL) with a
   * metadata-derived version and a readIssue rather than failing the whole
   * directory; content reads and mutation preconditions still require a hash.
   */
  private async statObservedFile(
    itemPath: WorkspacePath,
    stat: BigIntStats,
    operation: FsOperation,
    readRetry: ReadRetryBudget,
  ): Promise<ScannedFile> {
    // Hashing a cloud placeholder downloads it under the root lock. A stat
    // that only picks between an inline and a chunked read would then hold
    // every other operation in the workspace for the whole download. Version
    // it from what is already known.
    if (PLACEHOLDER_METADATA_OPERATIONS.has(operation) && this.isOnlineOnly(stat)) {
      return onlineOnlyFile(
        itemPath,
        stat,
        operation,
        this.rememberedContentDigest(itemPath, stat, { unsettled: true }),
      );
    }
    try {
      return await this.statStableFile(itemPath, operation, readRetry);
    } catch (error: unknown) {
      const translated = this.translateError(error, operation, itemPath, null);
      if (
        (operation !== 'list' && operation !== 'watch') ||
        !LISTABLE_READ_ISSUE_CODES.has(translated.code)
      ) {
        throw translated;
      }
      return unreadableFile(itemPath, stat, operation, translated);
    }
  }

  /** Compute a content-derived version while retaining no payload bytes. */
  private async statStableFileOnce(
    itemPath: WorkspacePath,
    operation: FsOperation,
  ): Promise<ScannedFile> {
    for (let attempt = 1; attempt <= MAX_STABLE_READ_ATTEMPTS; attempt += 1) {
      const abs = await this.resolveRead(itemPath, operation);
      const handle = await this.openReadableFile(abs);
      let stable: ScannedFile | null = null;
      try {
        const before = await handle.stat();
        if (!before.isFile()) {
          throw this.error(
            'type-mismatch',
            operation,
            itemPath,
            'Expected a file, found a directory.',
          );
        }
        // This exact metadata identity was already hashed; skip the reread.
        const remembered = this.rememberedContentDigest(itemPath, before);
        if (remembered !== null) return scannedFile(itemPath, before, null, operation, remembered);
        const hashed = handle.hashFile
          ? await handle.hashFile()
          : hashBytePayload(await handle.readFile());
        const after = await handle.stat();
        const validatedAfter = await this.resolveRead(itemPath, operation);
        const pathAfter = await statNodeReadableFile(validatedAfter);
        if (
          sameFileMetadata(before, after) &&
          sameFileMetadata(after, pathAfter) &&
          after.size === BigInt(hashed.byteLength)
        ) {
          this.rememberContentDigest(itemPath, after, hashed.digest);
          stable = scannedFile(itemPath, after, null, operation, hashed.digest);
        }
      } finally {
        await handle.close();
      }
      if (stable) return stable;
    }
    throw this.error('busy', operation, itemPath, 'File kept changing while it was hashed.');
  }

  private async scanEntry(
    itemPath: WorkspacePath,
    includeData: boolean,
    ancestors: ReadonlySet<string>,
    operation: FsOperation,
    budget: ScanBudget = { entries: 0, bytes: 0, readRetry: newReadRetryBudget() },
  ): Promise<ScannedEntry> {
    budget.entries += 1;
    if (budget.entries > this.traversalEntryLimit) {
      throw this.error(
        'quota-exceeded',
        operation,
        itemPath,
        'Filesystem traversal exceeds the entry limit.',
      );
    }
    const abs = await this.resolveRead(itemPath, operation);
    const stat = await fs.stat(abs, { bigint: true });
    if (stat.isFile()) {
      const file = await (includeData
        ? this.readStableFile(itemPath, operation, budget)
        : this.statObservedFile(itemPath, stat, operation, budget.readRetry));
      this.observeVersion(itemPath, file.root.version);
      return file;
    }
    if (!stat.isDirectory()) {
      throw this.error('not-supported', operation, itemPath, 'Unsupported filesystem entry type.');
    }

    const real = await fs.realpath(abs);
    if (ancestors.has(real)) {
      throw this.error('invalid-path', operation, itemPath, 'Symbolic-link cycle detected.');
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(real);
    this.observeVersion(itemPath, stableMetadataIdentity(stat));
    const recursive =
      includeData || operation === 'watch' || operation === 'move' || operation === 'remove';
    // Browsing and stat observe the directory itself. Only explicit tree
    // operations descend into collapsed children and consume a traversal budget.
    // The watcher never reports dot-entries or tool-managed folders, so its
    // baseline scan does not hash `.git` or `node_modules` either.
    const children = (recursive ? await fs.readdir(abs, { withFileTypes: true }) : [])
      .filter((child) => operation !== 'watch' || !isIgnoredWorkspaceEntryName(child.name))
      .sort((left, right) => compareText(left.name, right.name));
    const childScans: ScannedEntry[] = [];
    for (const child of children) {
      childScans.push(
        await this.scanEntry(
          workspacePathJoin(itemPath, child.name),
          includeData,
          nextAncestors,
          operation,
          budget,
        ),
      );
    }
    const version = versionForDirectory(itemPath, stat, this.directoryEpochs.get(itemPath) ?? 0);
    const root: FileSystemDirectorySnapshot = Object.freeze({
      kind: 'directory',
      path: itemPath,
      name: workspacePathBasename(itemPath),
      size: null,
      version,
      lastModified: stat.mtime.toISOString(),
    });
    return {
      root,
      entries: [root, ...childScans.flatMap((child) => child.entries)],
    };
  }

  private async scanSnapshot(): Promise<FileSystemSnapshot> {
    const scanned = await this.scanEntry(WORKSPACE_ROOT, true, new Set(), 'snapshot');
    const entries = scanned.entries
      .map((entry) =>
        entry.kind === 'file' ? Object.freeze({ ...entry, data: entry.data.slice(0) }) : entry,
      )
      .sort((left, right) => compareText(left.path, right.path));
    this.knownEntries.clear();
    this.remember(entries);
    return Object.freeze({
      version: scanned.root.version,
      entries: Object.freeze(entries),
    });
  }

  /** Reserve every destination exclusively; retain the source until publication is complete. */
  private async moveExclusive(
    sourcePath: WorkspacePath,
    destinationPath: WorkspacePath,
    source: ScannedEntry,
    sourceAbs: string,
    destinationAbs: string,
  ): Promise<void> {
    if (source.root.kind === 'file') {
      const original = await fs.lstat(sourceAbs, { bigint: true });
      await publishFileExclusive(sourceAbs, destinationAbs);
      const currentSource = await this.resolveMutation(sourcePath, 'move');
      if (!sameNodeIdentity(original, await fs.lstat(currentSource, { bigint: true }))) {
        throw this.error('conflict', 'move', sourcePath, 'The source changed during the move.');
      }
      await fs.unlink(sourceAbs);
      return;
    }
    // A portable exclusive directory move is a bounded copy/unlink transaction.
    // Following a directory alias while unlinking descendants would mutate the
    // aliased tree, so require actual entries for this operation.
    const originals = new Map<WorkspacePath, BigIntStats>();
    for (const entry of source.entries) {
      await this.resolveRead(entry.path, 'move');
      const stat = await fs.lstat(path.join(this.rootAbs, entry.path), { bigint: true });
      if (stat.isSymbolicLink())
        throw this.error(
          'not-supported',
          'move',
          entry.path,
          'Moving a directory containing symbolic links is not supported.',
        );
      originals.set(entry.path, stat);
    }
    const created: Array<{ path: WorkspacePath; stat: BigIntStats }> = [];
    const publishedEntries = new Map<WorkspacePath, BigIntStats>();
    let removingSource = false;
    const destinationFor = (entry: WorkspacePath) =>
      parseWorkspacePath(destinationPath + entry.slice(sourcePath.length));
    try {
      for (const entry of source.entries) {
        const destination = destinationFor(entry.path);
        const absolute =
          entry.path === sourcePath
            ? destinationAbs
            : await this.resolveMutation(destination, 'move');
        if (entry.kind === 'directory') await fs.mkdir(absolute);
        else await publishFileExclusive(await this.resolveRead(entry.path, 'move'), absolute);
        const stat = await fs.lstat(absolute, { bigint: true });
        created.push({ path: destination, stat });
        publishedEntries.set(destination, stat);
      }
      const current = await this.scanEntry(sourcePath, false, new Set(), 'move');
      if (treeContentVersion(current.entries) !== treeContentVersion(source.entries)) {
        throw this.error('conflict', 'move', sourcePath, 'The source changed during the move.');
      }
      for (const entry of [...source.entries].reverse()) {
        const absolute = await this.resolveMutation(entry.path, 'move');
        const stat = await fs.lstat(absolute, { bigint: true });
        if (!sameNodeIdentity(stat, originals.get(entry.path)!)) {
          throw this.error(
            'conflict',
            'move',
            entry.path,
            'The source changed physical identity during the move.',
          );
        }
        const destination = await this.resolveRead(destinationFor(entry.path), 'move');
        const published = publishedEntries.get(destinationFor(entry.path))!;
        if (!sameNodeIdentity(await fs.lstat(destination, { bigint: true }), published)) {
          throw this.error(
            'conflict',
            'move',
            entry.path,
            'The destination changed during the move.',
          );
        }
        removingSource = true;
        if (entry.kind === 'file') await fs.unlink(absolute);
        else await fs.rmdir(absolute);
      }
    } catch (error: unknown) {
      // Once source removal begins, preserve all published data for recovery.
      if (!removingSource) {
        for (const entry of [...created].reverse()) {
          try {
            const absolute = await this.resolveMutation(entry.path, 'move');
            if (!sameNodeIdentity(await fs.lstat(absolute, { bigint: true }), entry.stat)) continue;
            if (entry.stat.isDirectory()) await fs.rmdir(absolute);
            else await fs.unlink(absolute);
          } catch {
            /* Keep partial state intact when exclusive cleanup cannot be proved. */
          }
        }
      }
      throw error;
    }
  }

  private async planParents(
    itemPath: WorkspacePath,
    createParents: boolean,
    operation: FsOperation,
  ): Promise<WorkspacePath[]> {
    const missing: WorkspacePath[] = [];
    for (const parent of parentChain(itemPath)) {
      if (!parent) continue;
      const kind = await this.nativeKind(parent, operation);
      if (kind === 'file') {
        throw this.error('type-mismatch', operation, parent, 'A parent path is a file.');
      }
      if (kind === null) {
        if (!createParents) {
          throw this.error('not-found', operation, parent, 'Parent directory does not exist.');
        }
        missing.push(parent);
      }
    }
    return missing;
  }

  private async createDirectories(paths: readonly WorkspacePath[]): Promise<void> {
    for (const directoryPath of paths) {
      const abs = await this.resolveMutation(directoryPath, 'create-directory');
      await fs.mkdir(abs);
    }
  }

  private async rollbackDirectories(paths: readonly WorkspacePath[]): Promise<void> {
    for (const directoryPath of [...paths].reverse()) {
      try {
        const abs = await this.resolveMutation(directoryPath, 'move');
        await fs.rmdir(abs);
      } catch {
        // Best effort: never replace the primary move error.
      }
    }
  }

  private assertExpectedVersion(
    entry: FileSystemSnapshotEntry | undefined,
    expected: FileSystemVersion | null | undefined,
    operation: FsOperation,
    itemPath: WorkspacePath,
  ): void {
    if (expected === undefined) return;
    if (expected !== null) parseFileSystemVersion(expected);
    if (expected === null ? !entry : entry?.version === expected) return;
    throw this.error('conflict', operation, itemPath, 'Entry version does not match.');
  }

  private async emitCreatedDirectories(
    paths: readonly WorkspacePath[],
    operation: FsOperation,
  ): Promise<void> {
    for (const directoryPath of paths) {
      const scanned = await this.scanEntry(directoryPath, false, new Set(), operation);
      this.remember(scanned.entries);
      this.emit({
        type: 'created',
        kind: 'directory',
        path: directoryPath,
        destinationPath: null,
        version: scanned.root.version,
        previousVersion: null,
      });
    }
  }

  private emit(event: PendingWatchEvent): void {
    this.invalidateAncestors(event.path);
    if (event.destinationPath) this.invalidateAncestors(event.destinationPath);
    const complete: FileSystemWatchEvent = Object.freeze({
      ...event,
      sequence: ++this.eventSequence,
      origin: 'local',
    });
    for (const watcher of [...this.watchers]) {
      try {
        watcher.listener(complete);
      } catch {
        // Observers cannot roll back a completed filesystem operation.
      }
    }
  }

  private emitExternal(event: PendingWatchEvent): void {
    const complete: FileSystemWatchEvent = Object.freeze({
      ...event,
      sequence: ++this.eventSequence,
      origin: 'external',
    });
    for (const watcher of [...this.watchers]) {
      try {
        watcher.listener(complete);
      } catch {
        // Isolate observers.
      }
    }
  }

  private notifyWatchError(error: unknown, itemPath: WorkspacePath | null = null): void {
    const typed = this.translateError(error, 'watch', itemPath, null);
    for (const watcher of [...this.watchers]) {
      try {
        watcher.onError?.(typed);
      } catch {
        // Isolate observers.
      }
    }
  }

  private ensureWatchSession(): Promise<void> {
    const current = this.watchSession;
    if (current) {
      if (current.state === 'opening' || current.state === 'open') return current.ready;
      if (current.state === 'closing') {
        return current.closePromise!.then(() => {
          if (this.disposed || this.watchers.size === 0) return;
          return this.ensureWatchSession();
        });
      }
    }

    const session: WatchSession = {
      state: 'opening',
      handle: null,
      ready: Promise.resolve(),
      closePromise: null,
      removeEventListener: null,
      removeErrorListener: null,
    };
    this.watchSession = session;
    session.ready = this.openWatchSession(session);
    return session.ready;
  }

  private async openWatchSession(session: WatchSession): Promise<void> {
    try {
      const before = await this.watchBaseline();
      if (isClosingWatchSession(session)) return;
      const physicalRoot = await fs.realpath(await this.roots.resolvePhysical(this.rootPath, ''));
      if (isClosingWatchSession(session)) return;
      const handle = this.acquireWatcher(physicalRoot);
      session.handle = handle;
      if (!isClosingWatchSession(session)) {
        session.removeEventListener = handle.onEvent((event) =>
          this.enqueueExternalEvent(session, event),
        );
        session.removeErrorListener = handle.onError((error) => {
          if (this.watchSession === session && !isClosingWatchSession(session)) {
            this.notifyWatchError(error);
          }
        });
      }
      await handle.ready;
      if (isClosingWatchSession(session)) return;
      const after = await this.watchBaseline();
      if (isClosingWatchSession(session)) return;
      // Something changed while the watcher was starting, unseen by it.
      if (!sameIdentities(before, after)) {
        this.emitExternal({
          type: 'overflow',
          kind: null,
          path: WORKSPACE_ROOT,
          destinationPath: null,
          version: null,
          previousVersion: null,
        });
      }
      session.state = 'open';
    } catch (error: unknown) {
      const typed = this.translateError(error, 'watch', null, null);
      if (!isClosingWatchSession(session)) this.notifyWatchError(typed);
      throw typed;
    }
  }

  private closeWatchSession(): Promise<void> {
    const session = this.watchSession;
    if (!session || session.state === 'closed') return Promise.resolve();
    if (session.closePromise) return session.closePromise;

    session.state = 'closing';
    session.removeEventListener?.();
    session.removeErrorListener?.();
    session.removeEventListener = null;
    session.removeErrorListener = null;
    session.closePromise = (async () => {
      try {
        await session.ready.catch(() => undefined);
        session.removeEventListener?.();
        session.removeErrorListener?.();
        await this.externalEventTail;
        await session.handle?.dispose();
      } finally {
        session.state = 'closed';
        if (this.watchSession === session) this.watchSession = null;
        this.echoBatches.splice(0);
      }
    })();
    return session.closePromise;
  }

  private async handleExternalEvent(
    session: WatchSession,
    event: WorkspaceWatcherEvent,
  ): Promise<void> {
    let itemPath: WorkspacePath | null = null;
    try {
      if (this.watchSession !== session || isClosingWatchSession(session)) return;
      itemPath = parseWorkspacePath(event.path);
      // Rehash anything another process touched, even if its metadata looks unchanged.
      this.contentDigests.delete(itemPath);
      if (await this.shouldSuppressEcho(itemPath)) return;
      if (this.watchSession !== session || isClosingWatchSession(session)) return;

      if (event.type === 'removed') {
        const current = await this.tryScanEntry(itemPath, false, 'watch');
        if (current) {
          this.remember(current.entries);
          this.emitExternal({
            type: 'overflow',
            kind: null,
            path: WORKSPACE_ROOT,
            destinationPath: null,
            version: null,
            previousVersion: null,
          });
          return;
        }
        const previous = this.knownEntries.get(itemPath);
        this.forget(itemPath, event.kind === 'directory');
        this.emitExternal({
          type: 'removed',
          kind: previous?.kind ?? event.kind,
          path: itemPath,
          destinationPath: null,
          version: null,
          previousVersion: previous?.version ?? null,
        });
        return;
      }

      // The watch baseline versions no file, so a path seen for the first
      // time here may have changed since the folders above it were versioned.
      // Move them on, as a second, different observation of it would.
      const seenBefore = this.observedVersions.has(itemPath);
      const scanned = await this.tryScanEntry(itemPath, false, 'watch');
      if (!scanned) {
        this.emitExternal({
          type: 'overflow',
          kind: null,
          path: WORKSPACE_ROOT,
          destinationPath: null,
          version: null,
          previousVersion: null,
        });
        return;
      }
      if (!seenBefore) this.invalidateAncestors(itemPath);
      const previous = this.knownEntries.get(itemPath);
      this.remember(scanned.entries);
      this.emitExternal({
        type: event.type,
        kind: scanned.root.kind,
        path: itemPath,
        destinationPath: null,
        version: scanned.root.version,
        previousVersion: previous?.version ?? null,
      });
    } catch (error: unknown) {
      this.notifyWatchError(error, itemPath);
    }
  }

  private enqueueExternalEvent(session: WatchSession, event: WorkspaceWatcherEvent): Promise<void> {
    const run = this.externalEventTail.then(
      () => this.handleExternalEvent(session, event),
      () => this.handleExternalEvent(session, event),
    );
    this.externalEventTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private beginEchoBatch(rules: readonly EchoRule[]): EchoBatch | null {
    const session = this.watchSession;
    if (!session || session.state === 'closing' || session.state === 'closed') return null;
    this.pruneEchoBatches();
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const batch: EchoBatch = {
      rules,
      expectedEntries: new Map(),
      invalidatedPaths: new Set(),
      ready,
      resolveReady,
      state: 'pending',
      expiresAt: Number.POSITIVE_INFINITY,
    };
    this.echoBatches.push(batch);
    return batch;
  }

  private settleEchoBatch(batch: EchoBatch | null): void {
    if (!batch || batch.state !== 'pending') return;
    for (const rule of batch.rules) {
      if (rule.expected !== 'present') continue;
      for (const [itemPath, entry] of this.knownEntries) {
        if (
          itemPath === rule.path ||
          (rule.recursive && workspacePathContains(rule.path, itemPath, false))
        ) {
          batch.expectedEntries.set(itemPath, entry);
        }
      }
    }
    batch.state = 'settled';
    batch.expiresAt = Date.now() + LOCAL_ECHO_WINDOW_MS;
    batch.resolveReady();
  }

  private cancelEchoBatch(batch: EchoBatch | null): void {
    if (!batch || batch.state !== 'pending') return;
    batch.state = 'cancelled';
    batch.resolveReady();
    const index = this.echoBatches.indexOf(batch);
    if (index >= 0) this.echoBatches.splice(index, 1);
  }

  private async shouldSuppressEcho(itemPath: WorkspacePath): Promise<boolean> {
    this.pruneEchoBatches();
    for (let batchIndex = this.echoBatches.length - 1; batchIndex >= 0; batchIndex -= 1) {
      const batch = this.echoBatches[batchIndex];
      const rule = [...batch.rules]
        .reverse()
        .find(
          (candidate) =>
            candidate.path === itemPath ||
            (candidate.recursive && workspacePathContains(candidate.path, itemPath, false)),
        );
      if (!rule || batch.invalidatedPaths.has(itemPath)) continue;
      await batch.ready;
      if (batch.state !== 'settled' || batch.expiresAt < Date.now()) continue;

      const current = await this.tryScanEntry(itemPath, false, 'watch');
      const expected = batch.expectedEntries.get(itemPath);
      const matches =
        rule.expected === 'absent'
          ? current === null
          : current !== null &&
            expected !== undefined &&
            sameEntryState(withoutData(current.root), expected);
      if (matches) return true;
      batch.invalidatedPaths.add(itemPath);
      return false;
    }
    return false;
  }

  private pruneEchoBatches(): void {
    const now = Date.now();
    for (let index = this.echoBatches.length - 1; index >= 0; index -= 1) {
      const batch = this.echoBatches[index];
      if (batch.state === 'cancelled' || batch.expiresAt < now) {
        this.echoBatches.splice(index, 1);
      }
    }
  }

  private remember(entries: readonly FileSystemSnapshotEntry[]): void {
    for (const entry of entries) {
      if (entry.kind === 'file') this.observeVersion(entry.path, entry.version);
      this.knownEntries.set(entry.path, withoutData(entry));
    }
  }

  /**
   * The digest last taken at exactly this metadata identity. One taken before
   * the file's times settled is not trusted for a file that can be read again
   * cheaply; a cloud placeholder (`unsettled: true`) cannot be read without a
   * download, so it keeps the version it was last read at.
   */
  private rememberedContentDigest(
    itemPath: WorkspacePath,
    stat: BigIntStats,
    options: { readonly unsettled?: boolean } = {},
  ): string | null {
    const remembered = this.contentDigests.get(itemPath);
    if (remembered?.identity !== stableMetadataIdentity(stat)) return null;
    return remembered.settled || options.unsettled ? remembered.digest : null;
  }

  private rememberContentDigest(itemPath: WorkspacePath, stat: BigIntStats, digest: string): void {
    this.contentDigests.delete(itemPath);
    if (this.contentDigests.size >= MAX_REMEMBERED_CONTENT_DIGESTS) {
      const oldest = this.contentDigests.keys().next();
      if (!oldest.done) this.contentDigests.delete(oldest.value);
    }
    // A file written in the last moment may be written again without moving
    // any of its times, so such a digest is not trusted for long.
    const settledBefore = BigInt(Math.floor(this.now())) * 1_000_000n - SETTLED_METADATA_AGE_NS;
    this.contentDigests.set(itemPath, {
      identity: stableMetadataIdentity(stat),
      digest,
      settled: stat.ctimeNs <= settledBefore && stat.mtimeNs <= settledBefore,
    });
  }

  private observeVersion(itemPath: WorkspacePath, version: string): void {
    const previous = this.observedVersions.get(itemPath);
    if (previous !== undefined && previous !== version) this.invalidateAncestors(itemPath);
    this.observedVersions.set(itemPath, version);
  }

  private invalidateAncestors(itemPath: WorkspacePath): void {
    if (!itemPath) return;
    for (const parent of parentChain(itemPath)) {
      this.directoryEpochs.set(parent, (this.directoryEpochs.get(parent) ?? 0) + 1);
    }
  }

  private forget(itemPath: WorkspacePath, recursive: boolean): void {
    this.invalidateAncestors(itemPath);
    this.knownEntries.delete(itemPath);
    this.observedVersions.delete(itemPath);
    this.directoryEpochs.delete(itemPath);
    this.contentDigests.delete(itemPath);
    if (!recursive) return;
    for (const candidate of [...this.knownEntries.keys()]) {
      if (workspacePathContains(itemPath, candidate, false)) {
        this.knownEntries.delete(candidate);
      }
    }
    for (const cache of [this.observedVersions, this.directoryEpochs, this.contentDigests]) {
      for (const candidate of cache.keys()) {
        if (workspacePathContains(itemPath, candidate, false)) cache.delete(candidate);
      }
    }
  }
}

function parentChain(itemPath: WorkspacePath): WorkspacePath[] {
  const parents: WorkspacePath[] = [];
  let current = workspacePathDirname(itemPath);
  while (true) {
    parents.unshift(current);
    if (!current) return parents;
    current = workspacePathDirname(current);
  }
}

function boundedProviderLimit(value: number | undefined, maximum: number, label: string): number {
  const selected = value ?? maximum;
  if (!Number.isSafeInteger(selected) || selected < 1) {
    throw new Error(`Invalid ${label} limit.`);
  }
  return Math.min(selected, maximum);
}

function versionForFile(itemPath: WorkspacePath, contentDigest: string): FileSystemVersion {
  const hash = createHash('sha256');
  hash.update('file-content-v1\0');
  hash.update(itemPath);
  hash.update('\0');
  hash.update(contentDigest);
  return parseFileSystemVersion(`sha256:${hash.digest('hex')}`);
}

/** Metadata-only identity for a file whose bytes could not be read when observed. */
function versionForUnreadableFile(itemPath: WorkspacePath, stat: BigIntStats): FileSystemVersion {
  const hash = createHash('sha256');
  hash.update('file-metadata-v1\0');
  hash.update(itemPath);
  hash.update('\0');
  hash.update(stableMetadataIdentity(stat));
  return parseFileSystemVersion(`sha256:${hash.digest('hex')}`);
}

function versionForDirectory(
  itemPath: WorkspacePath,
  stat: BigIntStats,
  observationEpoch: number,
): FileSystemVersion {
  const hash = createHash('sha256');
  hash.update('directory-observation-v2\0');
  hash.update(itemPath);
  hash.update('\0');
  hash.update(stableMetadataIdentity(stat));
  hash.update(`\0${observationEpoch}`);
  return parseFileSystemVersion(`sha256:${hash.digest('hex')}`);
}

function treeContentVersion(entries: readonly FileSystemSnapshotEntry[]): FileSystemVersion {
  const hash = createHash('sha256');
  for (const entry of [...entries].sort((left, right) => compareText(left.path, right.path))) {
    hash.update(
      JSON.stringify([
        entry.kind,
        entry.path,
        entry.kind === 'file' ? entry.version : entry.lastModified,
      ]),
    );
  }
  return parseFileSystemVersion(`sha256:${hash.digest('hex')}`);
}

function sameNodeIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev && left.ino === right.ino && left.isDirectory() === right.isDirectory()
  );
}

function snapshotFileSize(
  itemPath: WorkspacePath,
  stat: BigIntStats,
  operation: FsOperation,
): number {
  const size = Number(stat.size);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new FsError('not-supported', 'File size exceeds the safe provider range.', {
      operation,
      path: itemPath,
    });
  }
  return size;
}

function scannedFile(
  itemPath: WorkspacePath,
  stat: BigIntStats,
  data: ArrayBuffer | null,
  operation: FsOperation,
  contentDigest: string,
): ScannedFile {
  const base: FileSystemFileSnapshot = Object.freeze({
    kind: 'file',
    path: itemPath,
    name: workspacePathBasename(itemPath),
    size: snapshotFileSize(itemPath, stat, operation),
    version: versionForFile(itemPath, contentDigest),
    lastModified: stat.mtime.toISOString(),
  });
  const root: FileSystemSnapshotFile = Object.freeze({
    ...base,
    data: data?.slice(0) ?? new ArrayBuffer(0),
  });
  return { root, entries: [root] };
}

function unreadableFile(
  itemPath: WorkspacePath,
  stat: BigIntStats,
  operation: FsOperation,
  error: FsError,
): ScannedFile {
  const readIssue: FileSystemEntryReadIssue = Object.freeze({
    code: error.code,
    message: (error.message || 'The file could not be read.').slice(
      0,
      HOST_WIRE_LIMITS.messageCharacters,
    ),
  });
  const root: FileSystemSnapshotFile = Object.freeze({
    kind: 'file',
    path: itemPath,
    name: workspacePathBasename(itemPath),
    size: snapshotFileSize(itemPath, stat, operation),
    version: versionForUnreadableFile(itemPath, stat),
    lastModified: stat.mtime.toISOString(),
    readIssue,
    data: new ArrayBuffer(0),
  });
  return { root, entries: [root] };
}

/**
 * A cloud placeholder observed without reading its bytes.
 * A digest remembered from an earlier read keeps its content version stable
 * across eviction; otherwise the version comes from metadata.
 */
function onlineOnlyFile(
  itemPath: WorkspacePath,
  stat: BigIntStats,
  operation: FsOperation,
  rememberedDigest: string | null,
): ScannedFile {
  const root: FileSystemSnapshotFile = Object.freeze({
    kind: 'file',
    path: itemPath,
    name: workspacePathBasename(itemPath),
    size: snapshotFileSize(itemPath, stat, operation),
    version:
      rememberedDigest === null
        ? versionForUnreadableFile(itemPath, stat)
        : versionForFile(itemPath, rememberedDigest),
    lastModified: stat.mtime.toISOString(),
    onlineOnly: true,
    data: new ArrayBuffer(0),
  });
  return { root, entries: [root] };
}

function newReadRetryBudget(): ReadRetryBudget {
  return { remainingMs: TRANSIENT_READ_RETRY_BUDGET_MS };
}

function isTransientReadError(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof FsError) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code !== undefined && TRANSIENT_READ_ERROR_CODES.has(code);
}

/** Metadata fields that identify the observed file state without reading bytes. */
function stableMetadataIdentity(stat: BigIntStats): string {
  return [
    `dev:${stat.dev}`,
    `ino:${stat.ino}`,
    `size:${stat.size}`,
    `mtime-ns:${stat.mtimeNs}`,
    `ctime-ns:${stat.ctimeNs}`,
  ].join('\0');
}

function sameFileMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.isFile() &&
    right.isFile() &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

async function openNodeReadableFile(absolutePath: string): Promise<NodeWorkspaceReadableFile> {
  const handle = await fs.open(absolutePath, 'r');
  return {
    stat: () => handle.stat({ bigint: true }),
    readFile: () => handle.readFile(),
    hashFile: async () => {
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let byteLength = 0;
      let position = 0;
      while (true) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, position);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
        byteLength += bytesRead;
        position += bytesRead;
      }
      return { digest: hash.digest('hex'), byteLength };
    },
    close: () => handle.close(),
  };
}

/**
 * Observe the pathname's current target through a fresh descriptor. Node 22 on
 * Windows reports a volume device id for fstat but zero for stat(path), which
 * makes one unchanged file look like two identities. A second descriptor keeps
 * the strong device/inode replacement check while using comparable metadata.
 */
async function statNodeReadableFile(absolutePath: string): Promise<BigIntStats> {
  const handle = await fs.open(absolutePath, 'r');
  try {
    return await handle.stat({ bigint: true });
  } finally {
    await handle.close();
  }
}

function sha256Bytes(data: ArrayBuffer): string {
  return createHash('sha256').update(new Uint8Array(data)).digest('hex');
}

function hashBytePayload(data: ArrayBuffer | Uint8Array): {
  readonly digest: string;
  readonly byteLength: number;
} {
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  return {
    digest: createHash('sha256').update(bytes).digest('hex'),
    byteLength: bytes.byteLength,
  };
}

function withoutData(entry: FileSystemSnapshotEntry): FileSystemEntrySnapshot {
  if (entry.kind === 'directory') return entry;
  const { data: _data, ...snapshot } = entry;
  return Object.freeze(snapshot);
}

function copyBytes(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  const source = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return copy.buffer as ArrayBuffer;
}

interface MetadataListing {
  readonly entries: readonly FileSystemEntrySnapshot[];
  readonly descend: readonly WorkspacePath[];
}

/** A whole-workspace metadata listing stops past this many entries. */
const ENUMERATION_ENTRY_LIMIT = 1_000_000;

/** Folder failures that mean "not part of this listing" rather than "could not read". */
const ENUMERATION_SKIPPED_CODES: ReadonlySet<FsErrorCode | null> = new Set<FsErrorCode | null>([
  'not-found',
  'type-mismatch',
  'path-escape',
  'invalid-path',
]);

/**
 * A version from metadata alone (inode, size, modification time): it moves
 * whenever any of them does, without reading the file. Not comparable with
 * the content versions the rest of this provider returns.
 */
function versionForMetadata(stat: BigIntStats): FileSystemVersion {
  const kind = stat.isDirectory() ? 'd' : 'f';
  return parseFileSystemVersion(`meta:${kind}:${stat.ino}:${stat.size}:${stat.mtimeNs}`);
}

function compareSnapshots(left: FileSystemEntrySnapshot, right: FileSystemEntrySnapshot): number {
  if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1;
  return compareText(left.name, right.name);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Two watch baselines saw the same entries, each with the same identity. */
function sameIdentities(
  before: ReadonlyMap<WorkspacePath, string>,
  after: ReadonlyMap<WorkspacePath, string>,
): boolean {
  if (before.size !== after.size) return false;
  for (const [itemPath, identity] of before) {
    if (after.get(itemPath) !== identity) return false;
  }
  return true;
}

function sameEntryState(
  current: FileSystemEntrySnapshot,
  expected: FileSystemEntrySnapshot,
): boolean {
  return (
    current.kind === expected.kind &&
    current.version === expected.version &&
    current.lastModified === expected.lastModified &&
    current.size === expected.size
  );
}

function isClosingWatchSession(session: WatchSession): boolean {
  return session.state === 'closing' || session.state === 'closed';
}

function translateWorkspaceRootError(
  error: WorkspaceRootError,
  operation: FsOperation,
  itemPath: WorkspacePath | null,
  destinationPath: WorkspacePath | null,
): FsError {
  const code =
    error.code === 'path-escape'
      ? 'path-escape'
      : error.code === 'root-mutation'
        ? 'invalid-path'
        : 'permission-denied';
  return new FsError(code, error.message, {
    operation,
    path: itemPath ?? undefined,
    destinationPath: destinationPath ?? undefined,
  });
}
