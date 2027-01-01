/**
 * Preload script — exposes the typed DocBlocksHost API to the renderer
 * via contextBridge. No raw ipcRenderer leaks to the renderer.
 */

import { contextBridge, ipcRenderer } from 'electron';
import {
  parseAiDeviceFit,
  parseAiError,
  parseAiFactCheck,
  parseAiFactCheckRequest,
  parseOpenRequest,
} from '@bendyline/docblocks/host';
import { createAiHostBridge } from '@bendyline/gezel-app-kit/electron-preload';
import type {
  AiError,
  AiFactCheck,
  AiResult,
  DocBlocksHostAiAPI,
  DocBlocksHostAPI,
  DocBlocksHostFsV2API,
  DocBlocksHostExternalAPI,
  DocBlocksHostGitAPI,
  DocBlocksHostLifecycleAPI,
  DocBlocksHostShellAPI,
  DocBlocksHostClipboardAPI,
  DocBlocksHostExportAPI,
  DocBlocksHostWorkspacesAPI,
  DocBlocksHostFfmpegAPI,
  DocBlocksHostUpdaterAPI,
  ElectronWorkspaceInfo,
  GitCloneProgress,
  GitResult,
  GitStatus,
  HostPrepareCloseRequest,
  HostPrepareCloseResult,
  DocBlocksHostMenuAPI,
  HostEnvironment,
  MenuCommand,
  OpenRequest,
  UpdaterStatus,
} from '@bendyline/docblocks/host';
import {
  AI_CHANNELS,
  AI_KIT_CHANNEL_PREFIX,
  CLIPBOARD_CHANNELS,
  DIAGNOSTICS_CHANNELS,
  DIAGNOSTICS_EVENTS,
  EXPORTS_CHANNELS,
  EXTERNAL_CHANNELS,
  FFMPEG_CHANNELS,
  FILE_SYSTEM_V2_CHANNELS,
  FILE_SYSTEM_V2_EVENTS,
  GIT_CHANNELS,
  GIT_EVENTS,
  LIFECYCLE_EVENTS,
  MENU_EVENTS,
  OPEN_EVENTS,
  SHELL_CHANNELS,
  TRAY_CHANNELS,
  UPDATER_CHANNELS,
  UPDATER_EVENTS,
  WORKSPACES_CHANNELS,
} from '@bendyline/docblocks/host/ipc';
import { BufferedEventChannel } from './buffered-event-channel.js';
import { invoker, listen, notify } from './channel-invoker.js';
import {
  parseAiAvailabilityArgument,
  parseAiImagesAvailabilityArgument,
  parseHostEnvironmentArguments,
  parseSpeechAvailabilityArgument,
  parseEmbeddingsAvailabilityArgument,
} from '../shared/host-environment.js';
import { createAiImagesApi } from './ai-images-bridge.js';
import { createEmbeddingsApi } from './embeddings-bridge.js';
import { createNotificationsApi } from './notifications-bridge.js';
import { createSpeechApi } from './speech-bridge.js';

// The main process can dispatch launch argv as soon as the BrowserWindow is
// ready-to-show, before React effects subscribe. Install this preload listener
// immediately and bridge a bounded backlog once the renderer is ready.
const openRequestChannel = new BufferedEventChannel<OpenRequest>(
  32,
  () => undefined,
  (request) => {
    if (request.kind === 'external-file' || request.kind === 'external-bundle') {
      // A bounded preload backlog can discard an old navigation request. Its
      // opaque main-side capability must not outlive the request that owned it.
      void ipcRenderer
        .invoke(EXTERNAL_CHANNELS.revoke.name, request.resourceId)
        .catch(() => undefined);
    }
  },
);
ipcRenderer.on(OPEN_EVENTS.request.name, (_event, value: unknown) => {
  const request = parseOpenRequest(value);
  if (request) openRequestChannel.publish(request);
});

// ── fs ──────────────────────────────────────────────────────────────

const fs = FILE_SYSTEM_V2_CHANNELS;
const fsV2Api: DocBlocksHostFsV2API = {
  beginRead: invoker(fs.beginRead),
  readChunk: invoker(fs.readChunk),
  beginWrite: invoker(fs.beginWrite),
  writeChunk: invoker(fs.writeChunk),
  finishWrite: invoker(fs.finishWrite),
  closeTransfer: invoker(fs.closeTransfer),
  open: invoker(fs.open),
  stat: invoker(fs.stat),
  readFile: invoker(fs.readFile),
  readDirectory: invoker(fs.readDirectory),
  beginEnumerate: invoker(fs.beginEnumerate),
  continueEnumerate: invoker(fs.continueEnumerate),
  closeEnumerate: invoker(fs.closeEnumerate),
  writeFile: invoker(fs.writeFile),
  createDirectory: invoker(fs.createDirectory),
  remove: invoker(fs.remove),
  move: invoker(fs.move),
  snapshot: invoker(fs.snapshot),
  watchSubscribe: invoker(fs.watchSubscribe),
  watchUnsubscribe: invoker(fs.watchUnsubscribe),
  dispose: invoker(fs.dispose),
  onWatchMessage: (listener) => listen(FILE_SYSTEM_V2_EVENTS.watchMessage, listener),
};

// ── external (single OS-opened files) ───────────────────────────────

const externalApi: DocBlocksHostExternalAPI = {
  readText: invoker(EXTERNAL_CHANNELS.readText),
  readBinary: invoker(EXTERNAL_CHANNELS.readBinary),
  writeText: invoker(EXTERNAL_CHANNELS.writeText),
  writeBinary: invoker(EXTERNAL_CHANNELS.writeBinary),
  commitText: invoker(EXTERNAL_CHANNELS.commitText),
  commitBinary: invoker(EXTERNAL_CHANNELS.commitBinary),
  readRelativeMedia: invoker(EXTERNAL_CHANNELS.readRelativeMedia),
  revoke: invoker(EXTERNAL_CHANNELS.revoke),
};

// ── workspaces ──────────────────────────────────────────────────────

const workspacesApi: DocBlocksHostWorkspacesAPI = {
  list: invoker(WORKSPACES_CHANNELS.list),
  listMissing: invoker(WORKSPACES_CHANNELS.listMissing),
  getDefault: invoker(WORKSPACES_CHANNELS.getDefault),
  pickFolder: invoker(WORKSPACES_CHANNELS.pickFolder),
  register: invoker(WORKSPACES_CHANNELS.register),
  unregister: invoker(WORKSPACES_CHANNELS.unregister),
};

// ── shell ───────────────────────────────────────────────────────────

const shellApi: DocBlocksHostShellAPI = {
  revealInFolder: invoker(SHELL_CHANNELS.revealInFolder),
  openWorkspaceFolder: invoker(SHELL_CHANNELS.openWorkspaceFolder),
  openExternal: invoker(SHELL_CHANNELS.openExternal),
};

const clipboardApi: DocBlocksHostClipboardAPI = {
  writeText: invoker(CLIPBOARD_CHANNELS.writeText),
  writeWorkspacePath: invoker(CLIPBOARD_CHANNELS.writeWorkspacePath),
};

// ── exports ─────────────────────────────────────────────────────────

const exportApi: DocBlocksHostExportAPI = {
  openSaved: invoker(EXPORTS_CHANNELS.openSaved),
  resolveTarget: invoker(EXPORTS_CHANNELS.resolveTarget),
  pickTarget: (documentId, filename, currentGrantId) =>
    ipcRenderer.invoke(
      EXPORTS_CHANNELS.pickTarget.name,
      documentId,
      filename,
      currentGrantId ?? null,
    ),
  save: invoker(EXPORTS_CHANNELS.save),
  beginSave: invoker(EXPORTS_CHANNELS.beginSave),
  writeChunk: invoker(EXPORTS_CHANNELS.writeChunk),
  finishSave: invoker(EXPORTS_CHANNELS.finishSave),
  closeTransfer: invoker(EXPORTS_CHANNELS.closeTransfer),
};

// ── ffmpeg ──────────────────────────────────────────────────────────

const ffmpegApi: DocBlocksHostFfmpegAPI = {
  available: invoker(FFMPEG_CHANNELS.available),
  version: invoker(FFMPEG_CHANNELS.version),
};

// ── git ─────────────────────────────────────────────────────────────

function mintId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const gitApi: DocBlocksHostGitAPI = {
  capabilities: invoker(GIT_CHANNELS.capabilities),
  detectRepo: invoker(GIT_CHANNELS.detectRepo),
  grantExpandedRepo: invoker(GIT_CHANNELS.grantExpandedRepo),
  init: invoker(GIT_CHANNELS.init),
  status: invoker(GIT_CHANNELS.status),
  stage: invoker(GIT_CHANNELS.stage),
  unstage: invoker(GIT_CHANNELS.unstage),
  discard: invoker(GIT_CHANNELS.discard),
  commit: invoker(GIT_CHANNELS.commit),
  push: invoker(GIT_CHANNELS.push),
  pull: invoker(GIT_CHANNELS.pull),
  fetch: invoker(GIT_CHANNELS.fetch),
  listBranches: invoker(GIT_CHANNELS.listBranches),
  createBranch: invoker(GIT_CHANNELS.createBranch),
  checkoutBranch: invoker(GIT_CHANNELS.checkoutBranch),
  log: invoker(GIT_CHANNELS.log),
  commitFiles: invoker(GIT_CHANNELS.commitFiles),
  readFileAtRevision: invoker(GIT_CHANNELS.readFileAtRevision),
  listRemotes: invoker(GIT_CHANNELS.listRemotes),
  clone(url, onProgress) {
    const operationId = mintId('clone');
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: GitCloneProgress & { operationId: string },
    ) => {
      if (payload.operationId === operationId && onProgress) {
        onProgress({ phase: payload.phase, percent: payload.percent, detail: payload.detail });
      }
    };
    ipcRenderer.on(GIT_EVENTS.cloneProgress.name, listener);
    const result = (
      ipcRenderer.invoke(GIT_CHANNELS.clone.name, url, operationId) as Promise<
        GitResult<ElectronWorkspaceInfo | null>
      >
    ).finally(() => ipcRenderer.removeListener(GIT_EVENTS.cloneProgress.name, listener));
    return {
      result,
      cancel: () => {
        ipcRenderer.invoke(GIT_CHANNELS.cloneCancel.name, operationId).catch(() => undefined);
      },
    };
  },
  createPullRequest: invoker(GIT_CHANNELS.createPullRequest),
  onStatusChanged(repositoryId, listener) {
    const subscriptionId = mintId('git-status');
    const fn = (
      _event: Electron.IpcRendererEvent,
      payload: { subscriptionId: string; status: GitStatus },
    ) => {
      if (payload.subscriptionId === subscriptionId) listener(payload.status);
    };
    ipcRenderer.on(GIT_EVENTS.status.name, fn);
    ipcRenderer
      .invoke(GIT_CHANNELS.statusSubscribe.name, repositoryId, subscriptionId)
      .catch(() => undefined);
    return () => {
      ipcRenderer.removeListener(GIT_EVENTS.status.name, fn);
      ipcRenderer
        .invoke(GIT_CHANNELS.statusUnsubscribe.name, repositoryId, subscriptionId)
        .catch(() => undefined);
    };
  },
};

// ── updater ─────────────────────────────────────────────────────────

const updaterApi: DocBlocksHostUpdaterAPI = {
  checkForUpdates: invoker(UPDATER_CHANNELS.checkForUpdates),
  getVersion: invoker(UPDATER_CHANNELS.getVersion),
  quitAndInstall: invoker(UPDATER_CHANNELS.quitAndInstall),
  onStatus(listener) {
    const fn = (_event: Electron.IpcRendererEvent, status: UpdaterStatus) => listener(status);
    ipcRenderer.on(UPDATER_EVENTS.status.name, fn);
    return () => ipcRenderer.removeListener(UPDATER_EVENTS.status.name, fn);
  },
};

// ── ai ──────────────────────────────────────────────────────────────

function aiFailure(message: string, detail?: unknown): AiError {
  const text = detail instanceof Error ? detail.message : undefined;
  return {
    code: 'unknown',
    message,
    ...(text ? { detail: text.replaceAll('\0', '').slice(0, 2_000) } : {}),
  };
}

function parseFactCheckResult(value: unknown): AiResult<AiFactCheck> {
  const unreadable = aiFailure('DocBlocks received a fact check it could not read.');
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 2) {
    return { ok: false, error: unreadable };
  }
  const result = value as { ok?: unknown; value?: unknown; error?: unknown };
  if (result.ok === true && Object.hasOwn(value, 'value')) {
    const check = parseAiFactCheck(result.value);
    if (check) return { ok: true, value: check };
  }
  if (result.ok === false && Object.hasOwn(value, 'error')) {
    const error = parseAiError(result.error);
    if (error) return { ok: false, error };
  }
  return { ok: false, error: unreadable };
}

/**
 * The app kit's bridge: status, preferences, models and their downloads,
 * catalogs, chat and tool turns, each answer parsed before the page sees it
 * and each stream's id minted here, then scoped by main to this renderer.
 */
const kitAi = createAiHostBridge({
  ipcRenderer,
  channelPrefix: AI_KIT_CHANNEL_PREFIX,
  appName: 'DocBlocks',
});

/**
 * DocBlocks' namespace over the kit's. Its port has the same shapes; its
 * preferences carry DocBlocks' `reviewMode` through unchanged, and its
 * request purposes are the five DocBlocks names.
 */
const aiApi: DocBlocksHostAiAPI = {
  ...kitAi,
  // Only these differ in type from the kit's port: DocBlocks' preferences add
  // `reviewMode`, which the bridge carries as an app preference, and `chat`
  // is optional there but always built (the bridge is not given `chat: false`).
  // Everything else must match the kit as it stands.
  getPreferences: kitAi.getPreferences as DocBlocksHostAiAPI['getPreferences'],
  setPreferences: kitAi.setPreferences as DocBlocksHostAiAPI['setPreferences'],
  chat: kitAi.chat as DocBlocksHostAiAPI['chat'],
  async checkFacts(value) {
    const request = parseAiFactCheckRequest(value);
    if (!request) return { ok: false, error: aiFailure('That text is too long to check.') };
    return parseFactCheckResult(await ipcRenderer.invoke(AI_CHANNELS.checkFacts.name, request));
  },
  async deviceFit() {
    const fit = parseAiDeviceFit(await ipcRenderer.invoke(AI_CHANNELS.deviceFit.name));
    if (!fit) throw new Error('Invalid AI device fit');
    return fit;
  },
};

// ── event channels ──────────────────────────────────────────────────

let prepareCloseListener:
  | ((request: HostPrepareCloseRequest) => Promise<HostPrepareCloseResult>)
  | null = null;
const cancelCloseListeners = new Set<(requestId: string) => void>();
const resumeListeners = new Set<() => void>();

// The computer woke or was unlocked: whatever a sync client did meanwhile was not watched.
ipcRenderer.on(LIFECYCLE_EVENTS.resume.name, () => {
  for (const listener of [...resumeListeners]) listener();
});

ipcRenderer.on(
  LIFECYCLE_EVENTS.prepareClose.name,
  async (_event: Electron.IpcRendererEvent, request: HostPrepareCloseRequest) => {
    let result: HostPrepareCloseResult;
    if (!prepareCloseListener) {
      result = {
        status: 'blocked',
        code: 'not-ready',
        message: 'The document session is not ready.',
      };
    } else {
      try {
        result = await prepareCloseListener(request);
      } catch (error: unknown) {
        result = {
          status: 'blocked',
          code: 'save-failed',
          message: error instanceof Error ? error.message : 'Could not save the document.',
        };
      }
    }
    ipcRenderer.send(LIFECYCLE_EVENTS.prepareCloseResult.name, {
      requestId: request.requestId,
      result,
    });
  },
);

ipcRenderer.on(
  LIFECYCLE_EVENTS.cancelClose.name,
  (_event: Electron.IpcRendererEvent, requestId: string) => {
    for (const listener of [...cancelCloseListeners]) listener(requestId);
  },
);

const lifecycleApi: DocBlocksHostLifecycleAPI = {
  requestWindowClose() {
    ipcRenderer.send(LIFECYCLE_EVENTS.requestWindowClose.name);
  },
  onPrepareClose(listener) {
    prepareCloseListener = listener;
    return () => {
      if (prepareCloseListener === listener) prepareCloseListener = null;
    };
  },
  onCancelClose(listener) {
    cancelCloseListeners.add(listener);
    return () => cancelCloseListeners.delete(listener);
  },
  onResume(listener) {
    resumeListeners.add(listener);
    return () => {
      resumeListeners.delete(listener);
    };
  },
};

function onMenuCommand(listener: (cmd: MenuCommand) => void): () => void {
  const fn = (_event: Electron.IpcRendererEvent, cmd: MenuCommand) => listener(cmd);
  ipcRenderer.on(MENU_EVENTS.command.name, fn);
  return () => ipcRenderer.removeListener(MENU_EVENTS.command.name, fn);
}

function onOpenRequest(listener: (request: OpenRequest) => void): () => void {
  return openRequestChannel.subscribe(listener);
}

const menuApi: DocBlocksHostMenuAPI = {
  setPinnedDocuments(documents) {
    // Send plain, structured-cloneable records. The main process re-validates
    // the payload before building any menu item — nothing here is trusted.
    ipcRenderer.send(
      MENU_EVENTS.setPinnedDocuments.name,
      documents.map((document) => ({
        workspaceId: document.workspaceId,
        workspaceName: document.workspaceName,
        path: document.path,
      })),
    );
  },
  getTrayEnabled: invoker(TRAY_CHANNELS.getEnabled),
  setTrayEnabled: invoker(TRAY_CHANNELS.setEnabled),
};

// ── env ─────────────────────────────────────────────────────────────

// `appVersion` and `isDev` are main-owned and arrive on argv — see
// shared/host-environment.ts. They must never be re-derived from
// `process.env` here: `npm_package_version` exists only under an `npm run`
// script and `NODE_ENV` is unset in a packaged app, so doing so reported
// version 0.0.0 and isDev:true to every user of every packaged build.
const env: HostEnvironment = {
  surface: 'electron',
  // Suffixed onto the version in About and issue reports: "2.6.2 desktop".
  surfaceLabel: 'desktop',
  platform: process.platform as HostEnvironment['platform'],
  ...parseHostEnvironmentArguments(process.argv),
};

// ── expose ──────────────────────────────────────────────────────────

const host: DocBlocksHostAPI = {
  env,
  fsV2: fsV2Api,
  external: externalApi,
  workspaces: workspacesApi,
  shell: shellApi,
  clipboard: clipboardApi,
  exports: exportApi,
  ffmpeg: ffmpegApi,
  git: gitApi,
  updater: updaterApi,
  lifecycle: lifecycleApi,
  menu: menuApi,
  // Omitted, not stubbed, on a build that cannot do AI: capabilities are
  // derived from which members exist.
  ...(parseAiAvailabilityArgument(process.argv) ? { ai: aiNamespace() } : {}),
  // Likewise per engine: `transcribe` / `synthesize` exist only when main found
  // the engine, and the namespace only when it found at least one.
  ...speechNamespace(),
  // Only on a build that found its bundled embedding model.
  ...(parseEmbeddingsAvailabilityArgument(process.argv)
    ? { embeddings: createEmbeddingsApi(ipcRenderer) }
    : {}),
  notifications: createNotificationsApi(ipcRenderer),
  // Fire-and-forget into main's log file; main re-parses and rate-limits.
  diagnostics: {
    log: (entry) => notify(DIAGNOSTICS_EVENTS.log, entry),
    revealLogs: invoker(DIAGNOSTICS_CHANNELS.revealLogs),
  },
  onMenuCommand,
  onOpenRequest,
};

/** `images` exists only on a build that can generate them; see `aiImagesAvailabilityArguments`. */
function aiNamespace(): DocBlocksHostAiAPI {
  return parseAiImagesAvailabilityArgument(process.argv)
    ? { ...aiApi, images: createAiImagesApi(ipcRenderer, mintId) }
    : aiApi;
}

function speechNamespace(): Pick<DocBlocksHostAPI, 'speech'> {
  const availability = parseSpeechAvailabilityArgument(process.argv);
  if (!availability.stt && !availability.tts) return {};
  return { speech: createSpeechApi(ipcRenderer, availability, mintId) };
}

contextBridge.exposeInMainWorld('docBlocksHost', host);
