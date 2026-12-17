/**
 * Preload script — exposes the typed DocBlocksHost API to the renderer
 * via contextBridge. No raw ipcRenderer leaks to the renderer.
 */

import { contextBridge, ipcRenderer } from 'electron';
import {
  parseAiChatEvent,
  parseAiDeviceFit,
  parseAiFactCheck,
  parseAiFactCheckRequest,
  parseAiKnowledgeState,
  parseAiKnowledgeAction,
  parseAiKnowledgeQuery,
  parseAiKnowledgeArticlePage,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiChatKnowledge,
  parseAiError,
  parseAiModelDownloadInfoList,
  parseAiModelInstallEvent,
  parseAiStatus,
  parseAiTurnEvent,
  parseAiTurnToolCall,
  parseOpenRequest,
} from '@bendyline/docblocks/host';
import type {
  AiChatCompletion,
  AiError,
  AiModelDownloadInfo,
  AiModelInfo,
  AiResult,
  AiTurnCompletion,
  AiTurnEvent,
  AiTurnToolResult,
  DocBlocksHostAiAPI,
  DocBlocksHostAPI,
  DocBlocksHostFsAPI,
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
  HostFileSystemV2WatchMessage,
  MenuCommand,
  OpenRequest,
  UpdaterStatus,
} from '@bendyline/docblocks/host';
import type { FileSystemEntry, FileMeta } from '@bendyline/docblocks/filesystem';
import { BufferedEventChannel } from './buffered-event-channel.js';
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
      void ipcRenderer.invoke('external:revoke', request.resourceId).catch(() => undefined);
    }
  },
);
ipcRenderer.on('open-request', (_event, value: unknown) => {
  const request = parseOpenRequest(value);
  if (request) openRequestChannel.publish(request);
});

// ── fs ──────────────────────────────────────────────────────────────

const fsApi: DocBlocksHostFsAPI = {
  readFile: (workspaceId, p) => ipcRenderer.invoke('fs:readFile', workspaceId, p),
  writeFile: (workspaceId, p, content) =>
    ipcRenderer.invoke('fs:writeFile', workspaceId, p, content),
  commitFile: (workspaceId, p, content, expectedContent) =>
    ipcRenderer.invoke('fs:commitFile', workspaceId, p, content, expectedContent),
  delete: (workspaceId, p) => ipcRenderer.invoke('fs:delete', workspaceId, p),
  rename: (workspaceId, o, n) => ipcRenderer.invoke('fs:rename', workspaceId, o, n),
  readDirectory: (workspaceId, p) =>
    ipcRenderer.invoke('fs:readDirectory', workspaceId, p) as Promise<FileSystemEntry[]>,
  exists: (workspaceId, p) => ipcRenderer.invoke('fs:exists', workspaceId, p),
  createDirectory: (workspaceId, p) => ipcRenderer.invoke('fs:createDirectory', workspaceId, p),
  stat: (workspaceId, p) =>
    ipcRenderer.invoke('fs:stat', workspaceId, p) as Promise<FileMeta | null>,
  readBinary: (workspaceId, p) =>
    ipcRenderer.invoke('fs:readBinary', workspaceId, p) as Promise<ArrayBuffer | null>,
  writeBinary: (workspaceId, p, data) => ipcRenderer.invoke('fs:writeBinary', workspaceId, p, data),
  watch(workspaceId, onChange) {
    const subscriptionId = `sub-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let listening = true;
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { subscriptionId: string; path: string },
    ) => {
      if (payload.subscriptionId === subscriptionId) onChange(payload.path);
    };
    const stopListening = () => {
      if (!listening) return;
      listening = false;
      ipcRenderer.removeListener('fs:watch:event', listener);
    };
    ipcRenderer.on('fs:watch:event', listener);
    const subscribed = ipcRenderer.invoke('fs:watch:subscribe', workspaceId, subscriptionId);
    void subscribed.catch(stopListening);
    return () => {
      stopListening();
      void subscribed
        .then(() => ipcRenderer.invoke('fs:watch:unsubscribe', workspaceId, subscriptionId))
        .catch(() => undefined);
    };
  },
};

const fsV2Api: DocBlocksHostFsV2API = {
  beginRead: (instanceId, p) => ipcRenderer.invoke('fs:v2:beginRead', instanceId, p),
  readChunk: (instanceId, id, offset) =>
    ipcRenderer.invoke('fs:v2:readChunk', instanceId, id, offset),
  beginWrite: (instanceId, p, size, options) =>
    ipcRenderer.invoke('fs:v2:beginWrite', instanceId, p, size, options),
  writeChunk: (instanceId, id, offset, data) =>
    ipcRenderer.invoke('fs:v2:writeChunk', instanceId, id, offset, data),
  finishWrite: (instanceId, id) => ipcRenderer.invoke('fs:v2:finishWrite', instanceId, id),
  closeTransfer: (instanceId, id) => ipcRenderer.invoke('fs:v2:closeTransfer', instanceId, id),
  open: (request) => ipcRenderer.invoke('fs:v2:open', request),
  stat: (instanceId, p) => ipcRenderer.invoke('fs:v2:stat', instanceId, p),
  readFile: (instanceId, p) => ipcRenderer.invoke('fs:v2:readFile', instanceId, p),
  readDirectory: (instanceId, p) => ipcRenderer.invoke('fs:v2:readDirectory', instanceId, p),
  beginEnumerate: (instanceId, p) => ipcRenderer.invoke('fs:v2:beginEnumerate', instanceId, p),
  continueEnumerate: (instanceId, cursor) =>
    ipcRenderer.invoke('fs:v2:continueEnumerate', instanceId, cursor),
  closeEnumerate: (instanceId, cursor) =>
    ipcRenderer.invoke('fs:v2:closeEnumerate', instanceId, cursor),
  writeFile: (instanceId, p, data, options) =>
    ipcRenderer.invoke('fs:v2:writeFile', instanceId, p, data, options),
  createDirectory: (instanceId, p, options) =>
    ipcRenderer.invoke('fs:v2:createDirectory', instanceId, p, options),
  remove: (instanceId, p, options) => ipcRenderer.invoke('fs:v2:remove', instanceId, p, options),
  move: (instanceId, oldPath, newPath, options) =>
    ipcRenderer.invoke('fs:v2:move', instanceId, oldPath, newPath, options),
  snapshot: (instanceId) => ipcRenderer.invoke('fs:v2:snapshot', instanceId),
  watchSubscribe: (instanceId, subscriptionId) =>
    ipcRenderer.invoke('fs:v2:watchSubscribe', instanceId, subscriptionId),
  watchUnsubscribe: (instanceId, subscriptionId) =>
    ipcRenderer.invoke('fs:v2:watchUnsubscribe', instanceId, subscriptionId),
  dispose: (instanceId) => ipcRenderer.invoke('fs:v2:dispose', instanceId),
  onWatchMessage(listener) {
    const handler = (_event: Electron.IpcRendererEvent, message: HostFileSystemV2WatchMessage) =>
      listener(message);
    ipcRenderer.on('fs:v2:watchMessage', handler);
    return () => ipcRenderer.removeListener('fs:v2:watchMessage', handler);
  },
};

// ── external (single OS-opened files) ───────────────────────────────

const externalApi: DocBlocksHostExternalAPI = {
  readText: (resourceId) =>
    ipcRenderer.invoke('external:readText', resourceId) as Promise<string | null>,
  readBinary: (resourceId) =>
    ipcRenderer.invoke('external:readBinary', resourceId) as Promise<ArrayBuffer | null>,
  writeText: (resourceId, content) => ipcRenderer.invoke('external:writeText', resourceId, content),
  writeBinary: (resourceId, data) => ipcRenderer.invoke('external:writeBinary', resourceId, data),
  commitText: (resourceId, content, expectedContent) =>
    ipcRenderer.invoke('external:commitText', resourceId, content, expectedContent),
  commitBinary: (resourceId, data, expectedVersion) =>
    ipcRenderer.invoke('external:commitBinary', resourceId, data, expectedVersion),
  readRelativeMedia: (resourceId, relativePath) =>
    ipcRenderer.invoke(
      'external:readRelativeMedia',
      resourceId,
      relativePath,
    ) as Promise<ArrayBuffer | null>,
  revoke: (resourceId) => ipcRenderer.invoke('external:revoke', resourceId),
};

// ── workspaces ──────────────────────────────────────────────────────

const workspacesApi: DocBlocksHostWorkspacesAPI = {
  list: () => ipcRenderer.invoke('workspaces:list') as Promise<ElectronWorkspaceInfo[]>,
  listMissing: () => ipcRenderer.invoke('workspaces:listMissing') as Promise<string[]>,
  getDefault: () => ipcRenderer.invoke('workspaces:getDefault') as Promise<ElectronWorkspaceInfo>,
  pickFolder: () =>
    ipcRenderer.invoke('workspaces:pickFolder') as Promise<ElectronWorkspaceInfo | null>,
  register: (workspaceId) => ipcRenderer.invoke('workspaces:register', workspaceId),
  unregister: (id) => ipcRenderer.invoke('workspaces:unregister', id),
};

// ── shell ───────────────────────────────────────────────────────────

const shellApi: DocBlocksHostShellAPI = {
  revealInFolder: (workspaceId, workspacePath) =>
    ipcRenderer.invoke('shell:revealInFolder', workspaceId, workspacePath ?? ''),
  openWorkspaceFolder: (workspaceId) =>
    ipcRenderer.invoke('shell:openWorkspaceFolder', workspaceId),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
};

const clipboardApi: DocBlocksHostClipboardAPI = {
  writeText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  writeWorkspacePath: (workspaceId, workspacePath) =>
    ipcRenderer.invoke('clipboard:writeWorkspacePath', workspaceId, workspacePath),
};

// ── exports ─────────────────────────────────────────────────────────

const exportApi: DocBlocksHostExportAPI = {
  openSaved: (documentId, grantId) => ipcRenderer.invoke('exports:openSaved', documentId, grantId),
  resolveTarget: (documentId, filename) =>
    ipcRenderer.invoke('exports:resolveTarget', documentId, filename),
  pickTarget: (documentId, filename, currentGrantId) =>
    ipcRenderer.invoke('exports:pickTarget', documentId, filename, currentGrantId ?? null),
  save: (documentId, filename, grantId, data) =>
    ipcRenderer.invoke('exports:save', documentId, filename, grantId, data),
  beginSave: (documentId, filename, grantId, size) =>
    ipcRenderer.invoke('exports:beginSave', documentId, filename, grantId, size),
  writeChunk: (transferId, offset, data) =>
    ipcRenderer.invoke('exports:writeChunk', transferId, offset, data),
  finishSave: (transferId) => ipcRenderer.invoke('exports:finishSave', transferId),
  closeTransfer: (transferId) => ipcRenderer.invoke('exports:closeTransfer', transferId),
};

// ── ffmpeg ──────────────────────────────────────────────────────────

const ffmpegApi: DocBlocksHostFfmpegAPI = {
  available: () => ipcRenderer.invoke('ffmpeg:available'),
  version: () => ipcRenderer.invoke('ffmpeg:version'),
};

// ── git ─────────────────────────────────────────────────────────────

function mintId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const gitApi: DocBlocksHostGitAPI = {
  capabilities: () => ipcRenderer.invoke('git:capabilities'),
  detectRepo: (workspaceId) => ipcRenderer.invoke('git:detectRepo', workspaceId),
  grantExpandedRepo: (workspaceId, opts) =>
    ipcRenderer.invoke('git:grantExpandedRepo', workspaceId, opts),
  init: (workspaceId) => ipcRenderer.invoke('git:init', workspaceId),
  status: (repositoryId) => ipcRenderer.invoke('git:status', repositoryId),
  stage: (repositoryId, paths) => ipcRenderer.invoke('git:stage', repositoryId, paths),
  unstage: (repositoryId, paths) => ipcRenderer.invoke('git:unstage', repositoryId, paths),
  discard: (repositoryId, paths) => ipcRenderer.invoke('git:discard', repositoryId, paths),
  commit: (repositoryId, message, paths) =>
    ipcRenderer.invoke('git:commit', repositoryId, message, paths),
  push: (repositoryId, opts) => ipcRenderer.invoke('git:push', repositoryId, opts),
  pull: (repositoryId) => ipcRenderer.invoke('git:pull', repositoryId),
  fetch: (repositoryId) => ipcRenderer.invoke('git:fetch', repositoryId),
  listBranches: (repositoryId) => ipcRenderer.invoke('git:listBranches', repositoryId),
  createBranch: (repositoryId, name, opts) =>
    ipcRenderer.invoke('git:createBranch', repositoryId, name, opts),
  checkoutBranch: (repositoryId, name) =>
    ipcRenderer.invoke('git:checkoutBranch', repositoryId, name),
  log: (repositoryId, opts) => ipcRenderer.invoke('git:log', repositoryId, opts),
  commitFiles: (repositoryId, sha) => ipcRenderer.invoke('git:commitFiles', repositoryId, sha),
  readFileAtRevision: (repositoryId, p, revision) =>
    ipcRenderer.invoke('git:readFileAtRevision', repositoryId, p, revision),
  listRemotes: (repositoryId) => ipcRenderer.invoke('git:listRemotes', repositoryId),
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
    ipcRenderer.on('git:clone:progress', listener);
    const result = (
      ipcRenderer.invoke('git:clone', url, operationId) as Promise<
        GitResult<ElectronWorkspaceInfo | null>
      >
    ).finally(() => ipcRenderer.removeListener('git:clone:progress', listener));
    return {
      result,
      cancel: () => {
        ipcRenderer.invoke('git:clone:cancel', operationId).catch(() => undefined);
      },
    };
  },
  createPullRequest: (repositoryId) => ipcRenderer.invoke('git:createPullRequest', repositoryId),
  onStatusChanged(repositoryId, listener) {
    const subscriptionId = mintId('git-status');
    const fn = (
      _event: Electron.IpcRendererEvent,
      payload: { subscriptionId: string; status: GitStatus },
    ) => {
      if (payload.subscriptionId === subscriptionId) listener(payload.status);
    };
    ipcRenderer.on('git:status:event', fn);
    ipcRenderer.invoke('git:status:subscribe', repositoryId, subscriptionId).catch(() => undefined);
    return () => {
      ipcRenderer.removeListener('git:status:event', fn);
      ipcRenderer
        .invoke('git:status:unsubscribe', repositoryId, subscriptionId)
        .catch(() => undefined);
    };
  },
};

// ── updater ─────────────────────────────────────────────────────────

const updaterApi: DocBlocksHostUpdaterAPI = {
  checkForUpdates: () => ipcRenderer.invoke('updater:checkForUpdates'),
  getVersion: () => ipcRenderer.invoke('updater:getVersion'),
  quitAndInstall: () => ipcRenderer.invoke('updater:quitAndInstall'),
  onStatus(listener) {
    const fn = (_event: Electron.IpcRendererEvent, status: UpdaterStatus) => listener(status);
    ipcRenderer.on('updater:status', fn);
    return () => ipcRenderer.removeListener('updater:status', fn);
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

function parseAvailableModelsResult(value: unknown): AiResult<readonly AiModelDownloadInfo[]> {
  if (typeof value !== 'object' || value === null) {
    return { ok: false, error: aiFailure('DocBlocks received a model list it could not read.') };
  }
  const record = value as { ok?: unknown; value?: unknown; error?: unknown };
  if (record.ok === true) {
    const models = parseAiModelDownloadInfoList(record.value);
    return models
      ? { ok: true, value: models }
      : { ok: false, error: aiFailure('DocBlocks received a model list it could not read.') };
  }
  if (record.ok === false && typeof record.error === 'object' && record.error !== null) {
    const error = parseAiError(record.error);
    if (error) return { ok: false, error };
  }
  return { ok: false, error: aiFailure('DocBlocks received a model list it could not read.') };
}

function parseKnowledgeResult<T>(
  value: unknown,
  parse: (value: unknown) => T | null,
  unreadable = 'DocBlocks received catalog information it could not read.',
): AiResult<T> {
  if (typeof value === 'object' && value !== null && Object.keys(value).length === 2) {
    const result = value as { ok?: unknown; value?: unknown; error?: unknown };
    if (result.ok === true && Object.hasOwn(value, 'value')) {
      const parsed = parse(result.value);
      if (parsed !== null) return { ok: true, value: parsed };
    }
    if (result.ok === false && Object.hasOwn(value, 'error')) {
      const error = parseAiError(result.error);
      if (error) return { ok: false, error };
    }
  }
  return { ok: false, error: aiFailure(unreadable) };
}

const aiApi: DocBlocksHostAiAPI = {
  knowledge: {
    async state() {
      return parseKnowledgeResult(
        await ipcRenderer.invoke('ai:knowledge:state'),
        parseAiKnowledgeState,
      );
    },
    async find(value) {
      const query = parseAiKnowledgeQuery(value);
      if (query === null) return { ok: false, error: aiFailure('That search is too long.') };
      // Null is an answer here (no catalog is enabled), so it is boxed to get past
      // a parser for which null means unreadable.
      const result = parseKnowledgeResult(
        await ipcRenderer.invoke('ai:knowledge:find', query),
        (value) => {
          if (value === null) return { found: null };
          const found = parseAiChatKnowledge(value);
          return found ? { found } : null;
        },
        'DocBlocks received catalog passages it could not read.',
      );
      return result.ok ? { ok: true, value: result.value.found } : result;
    },
    async search(value) {
      const query = parseAiKnowledgeQuery(value);
      if (query === null) return { ok: false, error: aiFailure('That search is too long.') };
      // Null is an answer here (the provider cannot list articles), boxed as `find`'s is.
      const result = parseKnowledgeResult(
        await ipcRenderer.invoke('ai:knowledge:search', query),
        (value) => {
          if (value === null) return { articles: null };
          const articles = parseAiKnowledgeArticles(value);
          return articles ? { articles } : null;
        },
        'DocBlocks received catalog articles it could not read.',
      );
      return result.ok ? { ok: true, value: result.value.articles } : result;
    },
    async read(value) {
      const request = parseAiKnowledgeArticleRequest(value);
      if (!request) return { ok: false, error: aiFailure('That is not a catalog article.') };
      return parseKnowledgeResult(
        await ipcRenderer.invoke('ai:knowledge:read', request),
        parseAiKnowledgeArticlePage,
        'DocBlocks received a catalog article it could not read.',
      );
    },
    async update(value) {
      const action = parseAiKnowledgeAction(value);
      if (!action) return { ok: false, error: aiFailure('Invalid knowledge catalog action.') };
      const result = parseKnowledgeResult(
        await ipcRenderer.invoke('ai:knowledge:update', action),
        (value) => (value === null ? true : null),
      );
      return result.ok ? { ok: true, value: null } : result;
    },
  },
  async checkFacts(value) {
    const request = parseAiFactCheckRequest(value);
    if (!request) return { ok: false, error: aiFailure('That text is too long to check.') };
    return parseKnowledgeResult(
      await ipcRenderer.invoke('ai:checkFacts', request),
      parseAiFactCheck,
      'DocBlocks received a fact check it could not read.',
    );
  },
  async providerInstalled() {
    const installed: unknown = await ipcRenderer.invoke('ai:providerInstalled');
    if (typeof installed !== 'boolean') throw new Error('Invalid AI provider presence');
    return installed;
  },
  status: () => ipcRenderer.invoke('ai:status'),
  onStatus(listener) {
    const fn = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const status = parseAiStatus(value);
      if (status) listener(status);
    };
    ipcRenderer.on('ai:status', fn);
    return () => ipcRenderer.removeListener('ai:status', fn);
  },
  getPreferences: () => ipcRenderer.invoke('ai:getPreferences'),
  setPreferences: (patch) => ipcRenderer.invoke('ai:setPreferences', patch),
  connect: () => ipcRenderer.invoke('ai:connect'),
  disconnect: () => ipcRenderer.invoke('ai:disconnect'),
  models: () => ipcRenderer.invoke('ai:models'),
  async availableModels() {
    return parseAvailableModelsResult(await ipcRenderer.invoke('ai:availableModels'));
  },
  async deviceFit() {
    const fit = parseAiDeviceFit(await ipcRenderer.invoke('ai:deviceFit'));
    if (!fit) throw new Error('Invalid AI device fit');
    return fit;
  },
  installModel(modelId, onProgress) {
    const requestId = mintId('ai-model');
    let finished = false;
    let settle: (result: AiResult<AiModelInfo>) => void = () => undefined;
    const done = new Promise<AiResult<AiModelInfo>>((resolve) => {
      settle = resolve;
    });
    const finish = (result: AiResult<AiModelInfo>) => {
      if (finished) return;
      finished = true;
      ipcRenderer.removeListener('ai:modelInstall:event', listener);
      settle(result);
    };
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (finished || typeof payload !== 'object' || payload === null) return;
      const record = payload as { requestId?: unknown; event?: unknown };
      if (record.requestId !== requestId) return;
      const event = parseAiModelInstallEvent(record.event);
      if (!event) {
        const error = aiFailure('DocBlocks received model progress it could not read.');
        void ipcRenderer.invoke('ai:modelInstall:cancel', requestId).catch(() => undefined);
        finish({ ok: false, error });
        return;
      }
      if (event.kind === 'progress') onProgress?.(event.progress);
      else if (event.kind === 'done') finish({ ok: true, value: event.model });
      else finish({ ok: false, error: event.error });
    };
    ipcRenderer.on('ai:modelInstall:event', listener);
    ipcRenderer.invoke('ai:modelInstall:start', requestId, modelId).catch((cause: unknown) => {
      finish({
        ok: false,
        error: aiFailure('DocBlocks could not start the model download.', cause),
      });
    });
    return {
      done,
      cancel: () => {
        if (!finished) {
          void ipcRenderer.invoke('ai:modelInstall:cancel', requestId).catch(() => undefined);
        }
      },
    };
  },
  chat(request, onEvent) {
    // Minted here, in the bridge, and scoped to this renderer by main — the
    // caller never chooses it, so it cannot address anyone else's stream.
    const requestId = mintId('ai');
    let finished = false;
    let settle: (result: AiResult<AiChatCompletion>) => void = () => undefined;
    const done = new Promise<AiResult<AiChatCompletion>>((resolve) => {
      settle = resolve;
    });

    const deliver = (event: Parameters<typeof onEvent>[0]) => {
      try {
        onEvent(event);
      } catch {
        // A throwing consumer must not strand the stream's bookkeeping.
      }
    };
    const finish = (result: AiResult<AiChatCompletion>) => {
      if (finished) return;
      finished = true;
      ipcRenderer.removeListener('ai:chat:event', listener);
      settle(result);
    };
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (finished || typeof payload !== 'object' || payload === null) return;
      const record = payload as { requestId?: unknown; event?: unknown };
      if (record.requestId !== requestId) return;
      const event = parseAiChatEvent(record.event);
      if (!event) {
        const error = aiFailure('DocBlocks received a response it could not read. Try again.');
        void ipcRenderer.invoke('ai:chat:cancel', requestId).catch(() => undefined);
        deliver({ kind: 'error', error });
        finish({ ok: false, error });
        return;
      }
      deliver(event);
      if (event.kind === 'done') finish({ ok: true, value: event.completion });
      else if (event.kind === 'error') finish({ ok: false, error: event.error });
    };

    // Listen before starting: main may answer synchronously.
    ipcRenderer.on('ai:chat:event', listener);
    ipcRenderer.invoke('ai:chat:start', requestId, request).catch((cause: unknown) => {
      if (finished) return;
      const error = aiFailure('DocBlocks could not start the AI request. Try again.', cause);
      deliver({ kind: 'error', error });
      finish({ ok: false, error });
    });

    return {
      done,
      cancel: () => {
        if (!finished) void ipcRenderer.invoke('ai:chat:cancel', requestId).catch(() => undefined);
      },
    };
  },
  runTurn(request, handlers) {
    // Minted here and scoped to this renderer by main, as for `chat`.
    const requestId = mintId('ai');
    let finished = false;
    let settle: (result: AiResult<AiTurnCompletion>) => void = () => undefined;
    const done = new Promise<AiResult<AiTurnCompletion>>((resolve) => {
      settle = resolve;
    });
    /** Cancel listeners of the tool calls still running, by call id. */
    const running = new Map<string, Array<() => void>>();
    const stopCall = (callId: string) => {
      const listeners = running.get(callId);
      running.delete(callId);
      for (const listener of listeners ?? []) {
        try {
          listener();
        } catch {
          // A tool's own cleanup must not strand the others.
        }
      }
    };

    const deliver = (event: AiTurnEvent) => {
      try {
        handlers.onEvent(event);
      } catch {
        // A throwing consumer must not strand the turn's bookkeeping.
      }
    };
    const finish = (result: AiResult<AiTurnCompletion>) => {
      if (finished) return;
      finished = true;
      ipcRenderer.removeListener('ai:turn:event', onEvent);
      ipcRenderer.removeListener('ai:turn:tool-call', onToolCall);
      ipcRenderer.removeListener('ai:turn:tool-cancel', onToolCancel);
      for (const callId of [...running.keys()]) stopCall(callId);
      settle(result);
    };
    const mine = (payload: unknown): Record<string, unknown> | null => {
      if (finished || typeof payload !== 'object' || payload === null) return null;
      const record = payload as Record<string, unknown>;
      return record.requestId === requestId ? record : null;
    };
    const onEvent = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const record = mine(payload);
      if (!record) return;
      const event = parseAiTurnEvent(record.event);
      if (!event) {
        const error = aiFailure('DocBlocks received a response it could not read. Try again.');
        void ipcRenderer.invoke('ai:turn:cancel', requestId).catch(() => undefined);
        deliver({ kind: 'error', error });
        finish({ ok: false, error });
        return;
      }
      deliver(event);
      if (event.kind === 'done') finish({ ok: true, value: event.completion });
      else if (event.kind === 'error') finish({ ok: false, error: event.error });
    };
    const onToolCall = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const record = mine(payload);
      if (!record) return;
      const call = parseAiTurnToolCall(record.call);
      if (!call) return;
      const answer = (result: AiTurnToolResult) => {
        if (!running.delete(call.callId)) return;
        void ipcRenderer
          .invoke('ai:turn:tool-result', requestId, call.callId, result)
          .catch(() => undefined);
      };
      running.set(call.callId, []);
      Promise.resolve()
        .then(() =>
          handlers.onToolCall({
            ...call,
            onCancel: (listener) => {
              const listeners = running.get(call.callId);
              // Registered after the call was stopped: it is already cancelled.
              if (listeners) listeners.push(listener);
              else listener();
            },
          }),
        )
        .then(answer, (cause: unknown) =>
          answer({
            text: cause instanceof Error && cause.message ? cause.message : 'The tool failed.',
            isError: true,
          }),
        );
    };
    const onToolCancel = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const record = mine(payload);
      if (record && typeof record.callId === 'string') stopCall(record.callId);
    };

    // Listen before starting: main may answer synchronously.
    ipcRenderer.on('ai:turn:event', onEvent);
    ipcRenderer.on('ai:turn:tool-call', onToolCall);
    ipcRenderer.on('ai:turn:tool-cancel', onToolCancel);
    ipcRenderer.invoke('ai:turn:start', requestId, request).catch((cause: unknown) => {
      if (finished) return;
      const error = aiFailure('DocBlocks could not start the AI request. Try again.', cause);
      deliver({ kind: 'error', error });
      finish({ ok: false, error });
    });

    return {
      done,
      cancel: () => {
        if (!finished) void ipcRenderer.invoke('ai:turn:cancel', requestId).catch(() => undefined);
      },
    };
  },
};

// ── event channels ──────────────────────────────────────────────────

let prepareCloseListener:
  | ((request: HostPrepareCloseRequest) => Promise<HostPrepareCloseResult>)
  | null = null;
const cancelCloseListeners = new Set<(requestId: string) => void>();
const resumeListeners = new Set<() => void>();

// The computer woke or was unlocked: whatever a sync client did meanwhile was not watched.
ipcRenderer.on('lifecycle:resume', () => {
  for (const listener of [...resumeListeners]) listener();
});

ipcRenderer.on(
  'lifecycle:prepare-close',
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
    ipcRenderer.send('lifecycle:prepare-close-result', {
      requestId: request.requestId,
      result,
    });
  },
);

ipcRenderer.on('lifecycle:cancel-close', (_event: Electron.IpcRendererEvent, requestId: string) => {
  for (const listener of [...cancelCloseListeners]) listener(requestId);
});

const lifecycleApi: DocBlocksHostLifecycleAPI = {
  requestWindowClose() {
    ipcRenderer.send('lifecycle:request-window-close');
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
  ipcRenderer.on('menu:command', fn);
  return () => ipcRenderer.removeListener('menu:command', fn);
}

function onOpenRequest(listener: (request: OpenRequest) => void): () => void {
  return openRequestChannel.subscribe(listener);
}

const menuApi: DocBlocksHostMenuAPI = {
  setPinnedDocuments(documents) {
    // Send plain, structured-cloneable records. The main process re-validates
    // the payload before building any menu item — nothing here is trusted.
    ipcRenderer.send(
      'menu:setPinnedDocuments',
      documents.map((document) => ({
        workspaceId: document.workspaceId,
        workspaceName: document.workspaceName,
        path: document.path,
      })),
    );
  },
  getTrayEnabled: () => ipcRenderer.invoke('tray:getEnabled'),
  setTrayEnabled: (enabled) => ipcRenderer.invoke('tray:setEnabled', enabled),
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
  fs: fsApi,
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
