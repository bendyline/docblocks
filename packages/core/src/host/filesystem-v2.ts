import type {
  FileSystemCreateDirectoryOptions,
  FileSystemDirectorySnapshot,
  FileSystemEntrySnapshot,
  FileSystemEnumerationPage,
  FileSystemFileRead,
  FileSystemFileSnapshot,
  FileSystemMoveOptions,
  FileSystemProviderCapabilities,
  FileSystemRemoveOptions,
  FileSystemRemoveResult,
  FileSystemSnapshot,
  FileSystemWatchEvent,
  FileSystemWriteOptions,
  SerializedFsError,
  WorkspacePath,
} from '../filesystem/index.js';

/** File size and per-message size are deliberately separate budgets. */
export const FILE_SYSTEM_TRANSFER_LIMITS = Object.freeze({
  fileBytes: 1024 * 1024 * 1024,
  chunkBytes: 4 * 1024 * 1024,
  totalBytes: 2 * 1024 * 1024 * 1024,
  transfers: 4,
  idleMs: 120_000,
  lifetimeMs: 15 * 60_000,
});

export interface HostFileSystemReadTransfer {
  readonly transferId: string;
  readonly entry: FileSystemFileSnapshot;
}

/**
 * Children one directory listing may carry. Larger than the generic array
 * limit: a flat notes folder can hold tens of thousands of notes, and each
 * entry is a few hundred bytes. Recursive listings page instead (below).
 */
export const FILE_SYSTEM_DIRECTORY_LIMITS = Object.freeze({
  entries: 100_000,
});

/** Recursive metadata listings cross the bridge in pages, each under the array limit. */
export const FILE_SYSTEM_ENUMERATION_LIMITS = Object.freeze({
  /** Entries plus unreadable folders in one page. */
  pageEntries: 2_000,
  /** Open listings per provider instance. */
  sessions: 4,
  /** A listing nobody continues is closed after this long. */
  idleMs: 60_000,
});

/** One page of a metadata listing and the cursor for the next; null when it is complete. */
export interface HostFileSystemEnumerationStep {
  readonly cursor: string | null;
  readonly page: FileSystemEnumerationPage;
}

/** Stable capabilities shared by the Electron v2 client and native backend. */
export const ELECTRON_FILE_SYSTEM_V2_CAPABILITIES: FileSystemProviderCapabilities = Object.freeze({
  writeAtomicity: 'process',
  moveAtomicity: 'process',
  snapshotAtomicity: 'process',
  conditionalWrite: 'process',
  recursiveRemove: true,
  watch: true,
  caseSensitivity: 'platform',
  symlinkPolicy: 'follow-contained',
  durability: 'best-effort',
});

/** Explicit result envelope; Electron does not preserve custom Error fields. */
export type HostFileSystemV2Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SerializedFsError };

export interface HostFileSystemV2OpenRequest {
  readonly instanceId: string;
  /** Main-owned persisted workspace authority, never an absolute path. */
  readonly providerId: string;
  readonly label: string;
}

export type HostFileSystemV2WatchMessage =
  | {
      readonly instanceId: string;
      readonly subscriptionId: string;
      readonly kind: 'event';
      readonly event: FileSystemWatchEvent;
    }
  | {
      readonly instanceId: string;
      readonly subscriptionId: string;
      readonly kind: 'error';
      readonly error: SerializedFsError;
    };

/** Wire-level filesystem v2 API exposed by preload. */
export interface DocBlocksHostFsV2API {
  /** Validated during native bootstrap; available before a provider is mounted. */
  capabilitiesFor?(workspaceId: string): FileSystemProviderCapabilities;
  readonly transferLimits?: { readonly fileBytes: number; readonly chunkBytes: number };
  /** Optional for compatibility with older preload versions. */
  beginRead?(
    instanceId: string,
    path: WorkspacePath,
  ): Promise<HostFileSystemV2Result<HostFileSystemReadTransfer | null>>;
  readChunk?(
    instanceId: string,
    transferId: string,
    offset: number,
  ): Promise<HostFileSystemV2Result<ArrayBuffer>>;
  beginWrite?(
    instanceId: string,
    path: WorkspacePath,
    byteLength: number,
    options?: FileSystemWriteOptions,
  ): Promise<HostFileSystemV2Result<string>>;
  writeChunk?(
    instanceId: string,
    transferId: string,
    offset: number,
    data: ArrayBuffer | Uint8Array,
  ): Promise<HostFileSystemV2Result<null>>;
  finishWrite?(
    instanceId: string,
    transferId: string,
  ): Promise<HostFileSystemV2Result<FileSystemFileSnapshot>>;
  closeTransfer?(instanceId: string, transferId: string): Promise<HostFileSystemV2Result<null>>;
  /** Optional for compatibility with older preload versions; see `FileSystemProviderV2.enumerate`. */
  beginEnumerate?(
    instanceId: string,
    path: WorkspacePath,
  ): Promise<HostFileSystemV2Result<HostFileSystemEnumerationStep>>;
  continueEnumerate?(
    instanceId: string,
    cursor: string,
  ): Promise<HostFileSystemV2Result<HostFileSystemEnumerationStep>>;
  closeEnumerate?(instanceId: string, cursor: string): Promise<HostFileSystemV2Result<null>>;
  open(
    request: HostFileSystemV2OpenRequest,
  ): Promise<HostFileSystemV2Result<FileSystemProviderCapabilities>>;
  stat(
    instanceId: string,
    path: WorkspacePath,
  ): Promise<HostFileSystemV2Result<FileSystemEntrySnapshot | null>>;
  /**
   * One call per read. A file that fits one message comes back whole. A larger
   * one comes back as a read transfer the host has already begun: continue it
   * with `readChunk` and release it with `closeTransfer`. The host decides,
   * because only it can see the size without another round trip.
   */
  readFile(
    instanceId: string,
    path: WorkspacePath,
  ): Promise<HostFileSystemV2Result<FileSystemFileRead | HostFileSystemReadTransfer | null>>;
  readDirectory(
    instanceId: string,
    path: WorkspacePath,
  ): Promise<HostFileSystemV2Result<readonly FileSystemEntrySnapshot[]>>;
  writeFile(
    instanceId: string,
    path: WorkspacePath,
    data: ArrayBuffer | Uint8Array,
    options?: FileSystemWriteOptions,
  ): Promise<HostFileSystemV2Result<FileSystemFileSnapshot>>;
  createDirectory(
    instanceId: string,
    path: WorkspacePath,
    options?: FileSystemCreateDirectoryOptions,
  ): Promise<HostFileSystemV2Result<FileSystemDirectorySnapshot>>;
  remove(
    instanceId: string,
    path: WorkspacePath,
    options?: FileSystemRemoveOptions,
  ): Promise<HostFileSystemV2Result<FileSystemRemoveResult>>;
  move(
    instanceId: string,
    oldPath: WorkspacePath,
    newPath: WorkspacePath,
    options?: FileSystemMoveOptions,
  ): Promise<HostFileSystemV2Result<FileSystemEntrySnapshot>>;
  snapshot(instanceId: string): Promise<HostFileSystemV2Result<FileSystemSnapshot>>;
  watchSubscribe(instanceId: string, subscriptionId: string): Promise<HostFileSystemV2Result<null>>;
  watchUnsubscribe(
    instanceId: string,
    subscriptionId: string,
  ): Promise<HostFileSystemV2Result<null>>;
  dispose(instanceId: string): Promise<HostFileSystemV2Result<null>>;
  onWatchMessage(listener: (message: HostFileSystemV2WatchMessage) => void): () => void;
}
