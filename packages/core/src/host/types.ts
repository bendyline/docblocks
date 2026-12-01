/**
 * DocBlocksHostAPI — the contract exposed by the Electron desktop shell
 * to its renderer process via contextBridge.
 *
 * This file is the single source of truth for the host ↔ renderer
 * bridge. The Electron preload script exposes an implementation matching
 * this shape; the React renderer calls it through `window.docBlocksHost`.
 */

import type { FileCommitResult, FileSystemEntry, FileMeta } from '../filesystem/types.js';
import type { DocBlocksHostAiAPI } from './ai.js';
import type { DocBlocksHostFsV2API } from './filesystem-v2.js';
import type { DocBlocksHostGitAPI } from './git.js';
import type { DocBlocksHostEmbeddingsAPI } from './embeddings.js';
import type { DocBlocksHostNotificationsAPI } from './notifications.js';
import type { DocBlocksHostSpeechAPI } from './speech.js';
import type { HostPlatform, HostSurfaceKind } from './capabilities.js';

/** Filesystem operations scoped to a main-owned registered workspace id. */
export interface DocBlocksHostFsAPI {
  readFile(workspaceId: string, path: string): Promise<string | null>;
  writeFile(workspaceId: string, path: string, content: string): Promise<void>;
  commitFile(
    workspaceId: string,
    path: string,
    content: string,
    expectedContent: string | null,
  ): Promise<FileCommitResult>;
  delete(workspaceId: string, path: string): Promise<void>;
  rename(workspaceId: string, oldPath: string, newPath: string): Promise<void>;
  readDirectory(workspaceId: string, path: string): Promise<FileSystemEntry[]>;
  exists(workspaceId: string, path: string): Promise<boolean>;
  createDirectory(workspaceId: string, path: string): Promise<void>;
  stat(workspaceId: string, path: string): Promise<FileMeta | null>;
  readBinary(workspaceId: string, path: string): Promise<ArrayBuffer | null>;
  writeBinary(workspaceId: string, path: string, data: ArrayBuffer | Uint8Array): Promise<void>;
  /**
   * Subscribe to change notifications for a watched root. Returns an
   * unsubscribe function. The main process uses chokidar under the hood.
   */
  watch(workspaceId: string, onChange: (path: string) => void): () => void;
}

/** Descriptor returned for an Electron-managed workspace (backed by a folder). */
export interface ElectronWorkspaceInfo {
  id: string;
  name: string;
  /** Display/persistence metadata only. Privileged host calls accept `id`, never this path. */
  rootPath: string;
  /**
   * True for the app's own default workspace — the one DocBlocks creates and
   * may seed with its starter document. Folders the user picked or cloned are
   * never default. Hosts that cannot tell omit it.
   */
  isDefault?: boolean;
  /**
   * True when the platform deletes this workspace's files along with the app
   * (Android's private "On this device" storage). The shell warns while it is
   * open and offers to move its documents into a folder that outlives the app.
   */
  deletedWithApp?: boolean;
}

/** Workspace-management operations exposed to the renderer. */
export interface DocBlocksHostWorkspacesAPI {
  /** List only folders already persisted as trusted main-process roots. */
  list(): Promise<ElectronWorkspaceInfo[]>;
  /**
   * The ids of listed workspaces whose folder is not there now: deleted,
   * moved, or on a drive that is not attached. Checked on every call. A
   * folder that cannot be read, or does not answer quickly (an unreachable
   * network share), is not reported. Kept out of `list()`, which startup
   * waits on. Hosts that cannot tell omit it.
   */
  listMissing?(): Promise<string[]>;
  /**
   * Return the default workspace (creating DocBlocks inside the operating
   * system's Documents folder on first call, or the user's configured default).
   */
  getDefault(): Promise<ElectronWorkspaceInfo>;
  /**
   * Open the native folder picker. Returns null if the user cancels.
   * The selected folder is registered in the main process whitelist.
   */
  pickFolder?(): Promise<ElectronWorkspaceInfo | null>;
  /**
   * Re-register a previously picker-approved workspace by main-owned id.
   * Called on app startup before any filesystem operation.
   */
  register(workspaceId: string): Promise<void>;
  /** Remove a workspace from the trusted whitelist. */
  unregister(id: string): Promise<void>;
  /**
   * Make a listed workspace the one the host opens by default from now on.
   * Hosts whose default is fixed omit it.
   */
  setDefault?(id: string): Promise<void>;
}

/** Shell operations — reveal in Finder/Explorer, open external URLs. */
export interface DocBlocksHostShellAPI {
  /** Reveal a registered workspace root or one root-relative entry. */
  revealInFolder?(workspaceId: string, workspacePath?: string): Promise<void>;
  /** Open a registered workspace root in Finder or the platform file manager. */
  openWorkspaceFolder?(workspaceId: string): Promise<void>;
  /**
   * Open an HTTP(S) URL in the default browser, or a `mailto:` URL to support
   * in the default mail app. See `parseOpenExternalUrl`.
   */
  openExternal(url: string): Promise<void>;
}

/** Native clipboard operations exposed through the trusted host boundary. */
export interface DocBlocksHostClipboardAPI {
  /** Replace the system clipboard's plain-text contents. */
  writeText(text: string): Promise<void>;
  /** Resolve a registered workspace entry in main and copy its absolute path. */
  writeWorkspacePath?(workspaceId: string, workspacePath: string): Promise<void>;
}

/** Exact, main-owned export authority. The display path is never authority. */
export interface HostExportTargetGrant {
  /** Null means this is a display-only suggestion and save must show a picker. */
  grantId: string | null;
  displayPath: string;
}

/** Native export target selection and binary file writing. */
export interface DocBlocksHostExportAPI {
  /** Open a successfully saved grant in its default app; Markdown opens in DocBlocks. */
  openSaved?(documentId: string, grantId: string): Promise<void>;
  /** A share-sheet outcome is never a durable export target. Android can only report presentation. */
  share?(
    filename: string,
    data: ArrayBuffer | Uint8Array,
  ): Promise<'shared' | 'presented' | 'cancelled'>;
  /** Resolve an exact remembered grant or a display-only host suggestion. */
  resolveTarget?(documentId: string, filename: string): Promise<HostExportTargetGrant>;
  /** Open the native Save dialog and remember the selected target. */
  pickTarget?(
    documentId: string,
    filename: string,
    currentGrantId?: string | null,
  ): Promise<HostExportTargetGrant | null>;
  /** Write only to an exact target granted by the main process. */
  save(
    documentId: string,
    filename: string,
    grantId: string | null,
    data: ArrayBuffer | Uint8Array,
  ): Promise<HostExportTargetGrant | null>;
  /**
   * Open a chunked upload for an export too large for one `save` message.
   * Authority is settled before any bytes move: the grant must already exist.
   * Returns an owner-scoped transfer id.
   */
  beginSave?(documentId: string, filename: string, grantId: string, size: number): Promise<string>;
  /** Append the next in-order chunk of `EXPORT_TRANSFER_LIMITS.chunkBytes` or fewer. */
  writeChunk?(transferId: string, offset: number, data: ArrayBuffer | Uint8Array): Promise<void>;
  /** Publish a complete upload to its granted target; null when replacement is declined. */
  finishSave?(transferId: string): Promise<HostExportTargetGrant | null>;
  /** Discard an upload. Idempotent, and harmless after `finishSave`. */
  closeTransfer?(transferId: string): Promise<void>;
}

/** System ffmpeg detection. */
export interface DocBlocksHostFfmpegAPI {
  /** True if `ffmpeg` is available on PATH. */
  available(): Promise<boolean>;
  /** Version string from `ffmpeg -version`, or null if unavailable. */
  version(): Promise<string | null>;
}

/** Auto-updater control. */
export interface DocBlocksHostUpdaterAPI {
  /** Kick off a check without collapsing a failed check into "no update". */
  checkForUpdates(): Promise<UpdateCheckResult>;
  /** Current app version string. */
  getVersion(): Promise<string>;
  /**
   * Quit the app and apply a downloaded update. Should only be called
   * after an `UpdaterStatus` of kind `'downloaded'` has been observed.
   */
  quitAndInstall(): Promise<UpdateInstallResult>;
  /**
   * Subscribe to updater status events. Returns an unsubscribe function.
   */
  onStatus(listener: (status: UpdaterStatus) => void): () => void;
}

export type UpdateInstallResult = 'installing' | 'cancelled' | 'not-ready';

export type UpdateCheckResult =
  | { kind: 'available'; version: string }
  | { kind: 'not-available' }
  | { kind: 'store-managed' }
  | { kind: 'error'; message: string };

export type UpdaterStatus =
  | { kind: 'checking' }
  | { kind: 'available'; version: string; releaseNotes?: string; releaseUrl?: string }
  | { kind: 'not-available' }
  | { kind: 'downloading'; percent: number }
  | { kind: 'downloaded'; version: string; releaseNotes?: string; releaseUrl?: string }
  | { kind: 'error'; message: string };

/** Menu-command events pushed from the main process to the renderer. */
export type MenuCommand =
  | 'file:new'
  | 'file:openFolder'
  | 'file:revealWorkspace'
  | 'file:settings'
  | 'git:commit'
  | 'git:push'
  | 'git:pull'
  | 'git:fetch'
  | 'git:newBranch'
  | 'git:switchBranch'
  | 'git:history'
  | 'git:clone'
  | 'git:openOnRemote'
  | 'git:createPullRequest'
  | 'help:about'
  | 'help:checkForUpdates'
  | 'help:viewOnGitHub'
  /** Open (or refocus) the find bar in the active document. */
  | 'edit:find'
  /** Start or stop dictation into the active editor. */
  | 'edit:toggleDictation'
  /** Read the document (or the selection) aloud, or stop reading. */
  | 'edit:readAloud';

/**
 * One pinned document mirrored from the renderer into native menu surfaces.
 *
 * The renderer owns the authoritative pinned list (localStorage). The main
 * process only caches the latest snapshot so the tray / menu bar can offer a
 * one-click shortcut per document; it never persists or mutates it.
 */
export interface HostPinnedDocument {
  readonly workspaceId: string;
  readonly workspaceName: string;
  /** Canonical, root-relative workspace path. */
  readonly path: string;
}

/**
 * Renderer-to-main channel that keeps native menu surfaces in sync with
 * renderer-owned state.
 */
export interface DocBlocksHostMenuAPI {
  /**
   * Publish the current pinned-document list so the desktop tray can offer a
   * shortcut per document that activates it in the main window. Replaces any
   * previously published list; send an empty array to clear the shortcuts.
   */
  setPinnedDocuments(documents: readonly HostPinnedDocument[]): void;
  /**
   * Whether DocBlocks keeps an icon in the macOS menu bar, the Windows
   * notification area, or the Linux system tray. Off until the user turns it
   * on. Absent on a host without one.
   */
  getTrayEnabled?(): Promise<boolean>;
  /** Show or remove the tray icon, remembered across launches; resolves with the saved value. */
  setTrayEnabled?(enabled: boolean): Promise<boolean>;
}

/**
 * OS open-file / deep-link event resolved by the host.
 * - 'workspace-file': a file inside an already-registered workspace.
 * - 'external-file': a loose markdown file outside any workspace — opened in a
 *   transient workspace and saved through an opaque resource grant.
 * - 'external-bundle': a `.dbk`/zip bundle — unpacked into a transient
 *   workspace and re-zipped through an opaque resource grant on save.
 */
export type OpenRequest =
  | {
      kind: 'workspace-file';
      workspaceId: string;
      /** Slash-prefixed path relative to the workspace root. */
      path: string;
    }
  | { kind: 'external-file'; resourceId: string; name: string }
  | { kind: 'external-bundle'; resourceId: string; name: string };

/**
 * Read/write access to individual OS files the user has explicitly opened
 * (via "Open With" / deep link), outside the workspace-root whitelist. The
 * main process gates these with owner-scoped, exact-file capabilities.
 */
export interface DocBlocksHostExternalAPI {
  readText(resourceId: string): Promise<string | null>;
  readBinary(resourceId: string): Promise<ArrayBuffer | null>;
  writeText(resourceId: string, content: string): Promise<void>;
  writeBinary(resourceId: string, data: ArrayBuffer | Uint8Array): Promise<void>;
  commitText(
    resourceId: string,
    content: string,
    expectedContent: string | null,
  ): Promise<FileCommitResult>;
  commitBinary(
    resourceId: string,
    data: ArrayBuffer | Uint8Array,
    expectedVersion: string | null,
  ): Promise<ExternalBinaryCommitResult>;
  /**
   * Read, never write, a media file inside the folder of a loose markdown
   * grant, so the document's relative image paths render. `relativePath` is a
   * canonical `WorkspacePath` from that folder naming an image, audio, or video
   * file; it cannot climb out or follow a symbolic link. Resolves null when
   * the file does not exist. Bundle grants carry their media and refuse this.
   */
  readRelativeMedia?(resourceId: string, relativePath: string): Promise<ArrayBuffer | null>;
  /** Revoke one external resource when its transient document is closed. */
  revoke(resourceId: string): Promise<void>;
}

export type ExternalBinaryCommitResult =
  | { status: 'committed'; version: string }
  | { status: 'conflict'; version: string | null; data: ArrayBuffer | null };

/**
 * Environment metadata provided by the host.
 *
 * Read synchronously by the renderer, so a host implementation must have
 * these values in hand before it exposes the bridge — they cannot be awaited.
 *
 * Every field is main-process authority. A host must derive them from what it
 * actually knows about itself (in Electron: `app.getVersion()` and
 * `app.isPackaged`) and never from renderer-visible environment variables:
 * `npm_package_version` exists only under an `npm run` script and `NODE_ENV`
 * is unset in a packaged app, so both silently lie in exactly the builds users
 * install. `appVersion` in particular reaches users through the About surface
 * and issue-report URLs.
 */
export interface HostEnvironment {
  /** Which shell installed this bridge. Ask a capability, not this, wherever possible. */
  surface: HostSurfaceKind;
  /** Short user-facing label for About and issue reports: 'desktop', 'iOS', 'Android'. */
  surfaceLabel: string;
  platform: HostPlatform;
  /** Real, user-facing app version. Never a placeholder like '0.0.0'. */
  appVersion: string;
  /** True only in an unpackaged development run. */
  isDev: boolean;
}

export type HostCloseReason =
  | 'window-close'
  | 'app-quit'
  | 'update-install'
  | 'reload'
  | 'force-reload'
  /**
   * The OS is suspending the app. Unlike every reason above this is a deadline,
   * not a negotiation: iOS and Android will not let the app veto it, so a
   * `blocked` result cannot raise a dialog and must simply be journalled.
   */
  | 'app-background';

export interface HostPrepareCloseRequest {
  requestId: string;
  reason: HostCloseReason;
  /** Absolute epoch-millisecond deadline chosen by the main process. */
  deadline: number;
}

export type HostPrepareCloseResult =
  | { status: 'ready'; persistedRevision: number }
  | {
      status: 'blocked';
      code: 'save-failed' | 'external-conflict' | 'not-ready';
      message: string;
    };

/**
 * Main-owned close handshake. Preload privately correlates replies; the
 * renderer never chooses request or window identifiers.
 */
export interface DocBlocksHostLifecycleAPI {
  /** Request the main-owned guarded close path for this renderer window. */
  requestWindowClose?(): void;
  onPrepareClose(
    listener: (request: HostPrepareCloseRequest) => Promise<HostPrepareCloseResult>,
  ): () => void;
  onCancelClose?(listener: (requestId: string) => void): () => void;
  /** Observe current durable content after a native app returns to the foreground. */
  onResume?(listener: () => void): () => void;
  /** Return true when a dialog, drawer, or document navigation consumed Android Back. */
  onBack?(listener: () => boolean): () => void;
}

/** The full DocBlocks desktop host API. */
export interface DocBlocksHostAPI {
  env: HostEnvironment;
  fsV2: DocBlocksHostFsV2API;
  workspaces: DocBlocksHostWorkspacesAPI;

  /**
   * Everything below is optional because a host may genuinely not provide it —
   * a mobile shell has no updater, no native menu bar, and no Git. Marking
   * them optional is what turns "audit every isElectronHost() call site" into a
   * list the typechecker produces. Never reach for one directly: ask
   * `hostSupports(...)` first, or read it through a capability-gated branch.
   */
  fs?: DocBlocksHostFsAPI;
  external?: DocBlocksHostExternalAPI;
  shell?: DocBlocksHostShellAPI;
  clipboard?: DocBlocksHostClipboardAPI;
  exports?: DocBlocksHostExportAPI;
  ffmpeg?: DocBlocksHostFfmpegAPI;
  git?: DocBlocksHostGitAPI;
  updater?: DocBlocksHostUpdaterAPI;
  lifecycle?: DocBlocksHostLifecycleAPI;
  menu?: DocBlocksHostMenuAPI;
  /**
   * Absent entirely on a host that cannot do AI — an unsupported platform
   * omits the namespace rather than exposing one whose every call fails.
   */
  ai?: DocBlocksHostAiAPI;
  /**
   * Absent on a host with no speech engine for this platform. Present
   * independently of `ai`: speech engines run in the host and need only a
   * downloaded model, not a provider connection.
   */
  speech?: DocBlocksHostSpeechAPI;
  /**
   * Absent on a host that ships no embedding model. Independent of `ai`:
   * the model runs in the host, so semantic search needs no provider.
   */
  embeddings?: DocBlocksHostEmbeddingsAPI;
  /**
   * Reminders when tasks come due, and a count on the app icon. Absent on a
   * host that cannot notify.
   */
  notifications?: DocBlocksHostNotificationsAPI;
  /**
   * Subscribe to menu commands dispatched by the native menu.
   * Returns an unsubscribe function.
   */
  onMenuCommand?(listener: (cmd: MenuCommand) => void): () => void;
  /**
   * Subscribe to open-file / open-url requests from the OS.
   * Returns an unsubscribe function.
   */
  onOpenRequest(listener: (request: OpenRequest) => void): () => void;
}
