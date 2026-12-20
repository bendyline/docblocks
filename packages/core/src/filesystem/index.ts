export type {
  FileSystemProvider,
  FileSystemProviderWithV2,
  FileSystemEntry,
  FileEntry,
  FolderEntry,
  FileMeta,
  FileCommitResult,
} from './types.js';
export {
  getFileSystemProviderV2,
  hasFileSystemProviderV2,
  requireFileSystemProviderV2,
} from './types.js';
export { FileSystemTextFacade } from './text-facade.js';
export {
  resolveWikiArticlePath,
  findWikiArticle,
  suggestWikiArticles,
  wikiArticleExists,
  ensureWikiArticle,
} from './wiki-links.js';

export {
  WORKSPACE_ROOT,
  parseWorkspacePath,
  tryParseWorkspacePath,
  workspacePathToLegacy,
  workspacePathJoin,
  workspacePathDirname,
  workspacePathBasename,
  workspacePathContains,
  type WorkspacePath,
} from './workspace-path.js';
export {
  FsError,
  mapDomExceptionToFsErrorCode,
  mapNodeErrorCodeToFsErrorCode,
  isSerializedFsError,
  isQuotaExceededError,
  isPermissionDeniedError,
  serializeFsError,
  deserializeFsError,
  fsErrorFromUnknown,
  type FsErrorCode,
  type FsOperation,
  type SerializedFsError,
  type FsErrorContext,
} from './fs-error.js';
export { decodeUtf8Text, type DecodeUtf8TextOptions } from './utf8.js';
export {
  HANDLE_PERMISSION_QUERY_TIMEOUT_MS,
  hasTransientUserActivation,
  queryHandlePermission,
  requestHandlePermission,
  type HandlePermissionMode,
  type HandlePermissionOptions,
  type HandlePermissionState,
} from './handle-permission.js';
export type {
  FileSystemProviderV2,
  FileSystemProviderCapabilities,
  FileSystemVersion,
  FileSystemConditionalWriteStrength,
  FileSystemSymlinkPolicy,
  FileSystemAtomicity,
  FileSystemCaseSensitivity,
  FileSystemDurability,
  FileSystemEntryReadIssue,
  FileSystemEntrySnapshot,
  FileSystemFileSnapshot,
  FileSystemDirectorySnapshot,
  FileSystemFileRead,
  FileSystemSnapshot,
  FileSystemSnapshotEntry,
  FileSystemSnapshotFile,
  FileSystemWriteMode,
  FileSystemWriteOptions,
  FileSystemCreateDirectoryMode,
  FileSystemCreateDirectoryOptions,
  FileSystemRemoveOptions,
  FileSystemRemoveResult,
  FileSystemMoveOptions,
  FileSystemWatchEventType,
  FileSystemWatchEventOrigin,
  FileSystemWatchEvent,
  FileSystemEntryWatchEvent,
  FileSystemOverflowWatchEvent,
  FileSystemWatchListener,
  FileSystemWatchErrorListener,
  FileSystemWatchOptions,
  FileSystemWatchSubscription,
  FileSystemEnumerationPage,
  FileSystemEnumerateOptions,
} from './v2.js';
export { parseFileSystemVersion, tryParseFileSystemVersion } from './v2.js';
export {
  MemoryFileSystemProviderV2,
  type MemoryFilePayloadKind,
  type MemoryFileSystemV2CompatibilityFile,
  type MemoryFileSystemV2Replacement,
  type MemoryFileSystemV2ReplacementFile,
  type MemoryFileSystemV2State,
  type MemoryFileSystemV2StateFile,
} from './memory-provider-v2.js';
export {
  IndexedDBFileSystemProviderV2,
  type IndexedDBFileSystemProviderV2Options,
  type IndexedDBLegacyConflictReason,
  type IndexedDBLegacyConflictResolution,
  type IndexedDBLegacyMigrationConflict,
  type IndexedDBLegacyOpaqueDiscardTarget,
  type IndexedDBLegacyOpaqueRecord,
  type IndexedDBLegacyOpaqueRecordSummary,
  type IndexedDBLegacyOpaqueValue,
  type IndexedDBLegacyRecoveryCandidate,
  type IndexedDBLegacyRecoveryKind,
} from './indexeddb-provider-v2.js';
export {
  LegacyFileSystemProviderV2Adapter,
  type LegacyFilePayloadModel,
  type LegacyFileSystemProviderV2AdapterOptions,
} from './legacy-v2-adapter.js';

export { IndexedDBFileSystemProvider } from './indexeddb-provider.js';
export {
  MemoryFileSystemProvider,
  type MemoryFileSystemSnapshot,
  type MemoryFileSystemSnapshotFile,
} from './memory-provider.js';
export {
  createDbkWorkspaceSnapshot,
  replaceMemoryWorkspaceFromDbk,
  type DbkWorkspaceAssetLayout,
  type DbkWorkspaceSnapshot,
  type DbkWorkspaceSnapshotOptions,
} from './dbk-workspace.js';
export { IndexedDBContentContainer } from './indexeddb-content-container.js';
export { FileSystemContentContainer } from './filesystem-content-container.js';
export { createFileMediaProvider, type FileMediaProviderOptions } from './file-media-provider.js';
export {
  isDocumentMediaOrTimingPath,
  isDocumentMediaPath,
  isMediaTimingPath,
  MEDIA_TIMING_SUFFIX,
  resolveDocumentRelativeMediaPath,
} from './document-relative-media.js';
export {
  MARKDOWN_FILE_EXTENSIONS,
  SQUISQ_RUNTIME_DIRECTORY_NAME,
  WORKSPACE_METADATA_DIRECTORY_NAME,
  isBrowsableWorkspaceEntry,
  isCompanionDirectoryName,
  isDestinationFolderName,
  isDiscoverableWorkspaceEntry,
  isEnumeratedWorkspaceEntryName,
  isIgnoredWorkspaceEntryName,
  isMarkdownFileName,
} from './workspace-entry-rules.js';
export {
  documentCompanionPath,
  moveFileSystemEntry,
  type FileSystemEntryMoveOptions,
} from './move-entry.js';
export { imageEditCompanionPath, isEditableImagePath } from './companion-path.js';
export { moveFileBetweenWorkspaces } from './move-between.js';
export { rewriteCompanionReferences } from './companion-references.js';
export {
  publishFileSystemChangeHint,
  subscribeFileSystemChangeHints,
  type FileSystemChangeHint,
  type FileSystemChangeHintListener,
} from './change-hints.js';
export {
  CONFLICT_COPIES_DIRECTORY_NAME,
  CONFLICT_COPIES_OTHER_DIRECTORY_NAME,
  PREMERGE_COPY_LIFETIME_MS,
  PREMERGE_COPY_LIMIT,
  conflictCopyHash,
  conflictCopyScope,
  formatConflictCopyName,
  isConflictCopyPath,
  isReviewableConflictCopy,
  listConflictCopies,
  parseConflictCopyName,
  pruneConflictCopies,
  readConflictCopy,
  removeConflictCopy,
  sanitizeConflictCopyLabel,
  writeConflictCopy,
  type ConflictCopy,
  type ConflictCopyName,
  type ConflictCopyOrigin,
  type ConflictCopyScope,
  type WriteConflictCopyOptions,
  type WriteConflictCopyResult,
} from './conflict-copies.js';
export {
  FileSystemMoveRecoveryError,
  FileSystemPartialMoveError,
  isFileSystemMoveRecoveryError,
  isFileSystemMoveStateError,
  isFileSystemPartialMoveError,
  describeEntryMove,
  describePartialMove,
  type FileSystemEntryMoveState,
  type FileSystemMoveLocation,
  type FileSystemPartialMoveState,
  type FileSystemPathPresence,
} from './move-error.js';

export {
  NativeFileSystemProvider,
  isNativeFileSystemSupported,
  openNativeFolder,
  tryRestoreNativeFolder,
  chooseNativeFolderAgain,
  type NativeFolderRestore,
  type NativeFolderUnavailable,
  restoreNativeFolder,
  requestNativeFolderAccess,
  nativeFolderAccessLapsed,
  storeDirectoryHandle,
  loadDirectoryHandle,
  removeDirectoryHandle,
} from './native-provider.js';
export {
  NativeFileSystemProviderV2,
  NativeFileSystemMoveRecoveryError,
  type NativeFileSystemMovePathState,
  type NativeFileSystemMoveRecoveryState,
} from './native-provider-v2.js';

export { ElectronFileSystemProvider, isElectronHost } from './electron-provider.js';
export { ElectronFileSystemProviderV2 } from './electron-provider-v2.js';
