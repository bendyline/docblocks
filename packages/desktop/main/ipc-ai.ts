/**
 * IPC for `DocBlocksHostAiAPI`.
 *
 * Every handler is owner- and origin-checked and parses its arguments with the
 * shared AI wire policy. Streams are addressed by `(webContents, requestId)`:
 * the preload mints the id, and main scopes it to the renderer that started
 * the stream, so one renderer can neither cancel nor observe another's. A
 * renderer that reloads, navigates, crashes, or closes has its streams
 * cancelled — nobody is left to read them.
 */

import path from 'node:path';
import { BrowserWindow, app } from 'electron';
import type { WebContents } from 'electron';
import {
  HOST_WIRE_LIMITS,
  isAiImageModelId,
  isBoundedString,
  parseAiChatRequest,
  parseAiFactCheckRequest,
  parseAiImagePreferencesPatch,
  parseAiImageRequest,
  parseAiKnowledgeAction,
  parseAiKnowledgeQuery,
  parseAiKnowledgeArticleRequest,
  parseAiPreferencesPatch,
  parseAiTurnRequest,
  parseAiTurnToolResult,
} from '@bendyline/docblocks/host';
import type {
  AiChatEvent,
  AiImageEvent,
  AiImageInstallEvent,
  AiModelInstallEvent,
  AiTurnEvent,
  AiTurnToolResult,
} from '@bendyline/docblocks/host';

import { registerTrustedIpcHandler } from './ipc-authority.js';
import { OwnerOnlyFileCredentialStore } from './ai/ai-credentials.js';
import { refusedRequest } from './ai/ai-errors.js';
import { createSettingsAiPreferenceStore } from './ai/ai-preferences.js';
import { AiImageService } from './ai/ai-image-service.js';
import { AiService } from './ai/ai-service.js';
import { automationDeviceFit } from './ai/ai-device.js';
import { automationRequested } from './automation-hooks.js';
import { checkFacts } from './ai/fact-check.js';
import { GezelConnector } from './ai/gezel-connector.js';
import { resolveGezelNativeHost } from './ai/gezel-native-host.js';
import { imageGraphicsDriverBlock } from './ai/graphics-driver.js';
import { ImagePreferenceStore } from './ai/image-preferences.js';
import { readSettings, updateSettings } from './settings.js';

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export function createAiService(): AiService {
  const macAppStore = process.mas === true;
  const credentials = new OwnerOnlyFileCredentialStore(
    path.join(app.getPath('userData'), 'ai', 'gezel-credential.bin'),
  );
  return new AiService({
    connector: new GezelConnector({
      credentials,
      // Capture the person's Gezel home before the SDK temporarily points
      // GEZEL_HOME at DocBlocks' private hosted service. Detection and the
      // optional Connect action must continue to mean the standalone app.
      ...(macAppStore
        ? { hostHome: path.join(app.getPath('userData'), 'ai', 'gezel'), standalone: false }
        : { home: process.env.GEZEL_HOME?.trim() || path.join(app.getPath('home'), '.gezel') }),
      // Enabling AI is sufficient consent to run a private Gezel for
      // DocBlocks. Connecting the person's standalone Gezel remains optional.
      hostInProcess: true,
      hostNative: resolveGezelNativeHost({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        macAppStore,
      }),
    }),
    preferences: createSettingsAiPreferenceStore({ read: readSettings, update: updateSettings }),
    // An automated run answers for the device instead of measuring this one.
    ...(automationRequested(process.env)
      ? {
          deviceFit: async () => automationDeviceFit(process.env.DOCBLOCKS_E2E_AI_DEVICE),
        }
      : {}),
  });
}

/** Image generation rides the AI connection, in every desktop build including the Mac App Store's. */
export function createAiImageService(service: AiService): AiImageService {
  // The driver cannot change under a running app (the message asks for a
  // restart), and access is asked often, so look once.
  let driverBlock: ReturnType<typeof imageGraphicsDriverBlock> | undefined;
  return new AiImageService({
    images: () => service.imageProvider(),
    status: () => service.getStatus(),
    onStatus: (listener) => service.onStatus(listener),
    preferences: new ImagePreferenceStore(path.join(app.getPath('userData'), 'ai', 'images.json')),
    blocked: () =>
      driverBlock === undefined ? (driverBlock = imageGraphicsDriverBlock()) : driverBlock,
  });
}

function streamKey(ownerId: number, requestId: string): string {
  return `${ownerId}:${requestId}`;
}

/** End a stream that never started with the refusal, on the channel its caller listens to. */
function refuse(
  sender: WebContents,
  channel: 'ai:chat:event' | 'ai:turn:event',
  requestId: string,
  refusal: ReturnType<typeof refusedRequest>,
): void {
  console.warn(refusal.log);
  if (!sender.isDestroyed()) {
    sender.send(channel, { requestId, event: { kind: 'error', error: refusal.error } });
  }
}

function parseRequestId(value: unknown): string {
  if (typeof value !== 'string' || !REQUEST_ID.test(value)) {
    throw new Error('Invalid AI request id');
  }
  return value;
}

export function registerAiIpc(service: AiService, images: AiImageService | null = null): void {
  /** Live request ids per renderer, so cleanup can find them. */
  const chatOwners = new Map<number, Set<string>>();
  const turnOwners = new Map<number, Set<string>>();
  /** Tool calls a turn is waiting on its renderer to run, by stream key then call id. */
  const toolCalls = new Map<string, Map<string, (result: AiTurnToolResult) => void>>();
  const installOwners = new Map<number, Set<string>>();
  const renderOwners = new Map<number, Set<string>>();
  const imageInstallOwners = new Map<number, Set<string>>();
  const watched = new WeakSet<WebContents>();

  service.onStatus((status) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send('ai:status', status);
    }
  });

  const release = (ownerId: number) => {
    service.cancelKnowledge(`${ownerId}:knowledge`);
    const chatIds = chatOwners.get(ownerId);
    chatOwners.delete(ownerId);
    for (const requestId of chatIds ?? []) service.cancelChat(streamKey(ownerId, requestId));
    const turnIds = turnOwners.get(ownerId);
    turnOwners.delete(ownerId);
    for (const requestId of turnIds ?? []) endTurn(streamKey(ownerId, requestId), true);
    const installIds = installOwners.get(ownerId);
    installOwners.delete(ownerId);
    for (const requestId of installIds ?? []) {
      service.cancelModelInstall(streamKey(ownerId, requestId));
    }
    const renderIds = renderOwners.get(ownerId);
    renderOwners.delete(ownerId);
    for (const requestId of renderIds ?? []) images?.cancelGenerate(streamKey(ownerId, requestId));
    const imageInstallIds = imageInstallOwners.get(ownerId);
    imageInstallOwners.delete(ownerId);
    for (const requestId of imageInstallIds ?? []) {
      images?.cancelInstall(streamKey(ownerId, requestId));
    }
  };

  /** Claim a renderer-minted id for one stream; a reused id is a bug in the caller. */
  const claim = (owners: Map<number, Set<string>>, ownerId: number, requestId: string) => {
    let ids = owners.get(ownerId);
    if (!ids) {
      ids = new Set();
      owners.set(ownerId, ids);
    }
    if (ids.has(requestId)) throw new Error('Duplicate AI request id');
    ids.add(requestId);
  };

  /** Answers every call a turn still waits on, and stops the turn when asked. */
  const endTurn = (key: string, cancel: boolean) => {
    if (cancel) service.cancelTurn(key);
    const waiting = toolCalls.get(key);
    toolCalls.delete(key);
    for (const settle of waiting?.values() ?? []) {
      settle({ text: 'The tool did not finish: its window was closed.', isError: true });
    }
  };

  const watch = (sender: WebContents) => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const ownerId = sender.id;
    sender.once('destroyed', () => release(ownerId));
    sender.on('render-process-gone', () => release(ownerId));
    // Main-frame navigations only; in-page navigations keep the document.
    sender.on('did-navigate', () => release(ownerId));
  };

  registerTrustedIpcHandler('ai:providerInstalled', 0, () => service.providerInstalled());
  registerTrustedIpcHandler('ai:status', 0, () => service.getStatus());
  registerTrustedIpcHandler('ai:getPreferences', 0, () => service.getPreferences());

  registerTrustedIpcHandler('ai:setPreferences', 1, (_event, value: unknown) => {
    const patch = parseAiPreferencesPatch(value);
    if (!patch) throw new Error('Invalid AI preferences');
    return service.setPreferences(patch);
  });

  registerTrustedIpcHandler('ai:connect', 0, () => service.connect());
  registerTrustedIpcHandler('ai:disconnect', 0, () => service.disconnect());
  registerTrustedIpcHandler('ai:models', 0, () => service.listModels());
  registerTrustedIpcHandler('ai:availableModels', 0, () => service.listAvailableModels());
  // Provider-free like the fact check: it is asked while AI is off.
  registerTrustedIpcHandler('ai:deviceFit', 0, () => service.deviceFit());
  // Mechanical and provider-free: it works whatever the connection state.
  registerTrustedIpcHandler('ai:checkFacts', 1, (_event, value: unknown) => {
    const request = parseAiFactCheckRequest(value);
    if (!request) throw new Error('Invalid fact check request');
    return { ok: true, value: checkFacts(request) };
  });
  registerTrustedIpcHandler('ai:knowledge:state', 0, (event) => {
    watch(event.sender);
    return service.knowledgeState(`${event.sender.id}:knowledge`);
  });
  registerTrustedIpcHandler('ai:knowledge:find', 1, (event, value: unknown) => {
    const query = parseAiKnowledgeQuery(value);
    if (query === null) throw new Error('Invalid knowledge query');
    watch(event.sender);
    return service.findKnowledge(`${event.sender.id}:knowledge`, query);
  });
  registerTrustedIpcHandler('ai:knowledge:search', 1, (event, value: unknown) => {
    const query = parseAiKnowledgeQuery(value);
    if (query === null) throw new Error('Invalid knowledge query');
    watch(event.sender);
    return service.searchArticles(`${event.sender.id}:knowledge`, query);
  });
  registerTrustedIpcHandler('ai:knowledge:read', 1, (event, value: unknown) => {
    const request = parseAiKnowledgeArticleRequest(value);
    if (!request) throw new Error('Invalid knowledge article request');
    watch(event.sender);
    return service.readArticle(`${event.sender.id}:knowledge`, request);
  });
  registerTrustedIpcHandler('ai:knowledge:update', 1, (event, value: unknown) => {
    const action = parseAiKnowledgeAction(value);
    if (!action) throw new Error('Invalid knowledge catalog action');
    watch(event.sender);
    return service.updateKnowledge(`${event.sender.id}:knowledge`, action);
  });

  registerTrustedIpcHandler(
    'ai:chat:start',
    2,
    (event, requestIdValue: unknown, requestValue: unknown): void => {
      const requestId = parseRequestId(requestIdValue);
      const request = parseAiChatRequest(requestValue);
      if (!request) {
        refuse(event.sender, 'ai:chat:event', requestId, refusedRequest('chat', requestValue));
        return;
      }

      const sender = event.sender;
      const ownerId = sender.id;
      watch(sender);
      let ids = chatOwners.get(ownerId);
      if (!ids) {
        ids = new Set();
        chatOwners.set(ownerId, ids);
      }
      if (ids.has(requestId)) throw new Error('Duplicate AI request id');
      ids.add(requestId);

      service.startChat(streamKey(ownerId, requestId), request, (chatEvent: AiChatEvent) => {
        if (chatEvent.kind === 'done' || chatEvent.kind === 'error') {
          chatOwners.get(ownerId)?.delete(requestId);
        }
        if (!sender.isDestroyed()) sender.send('ai:chat:event', { requestId, event: chatEvent });
      });
    },
  );

  registerTrustedIpcHandler('ai:chat:cancel', 1, (event, requestIdValue: unknown): void => {
    const requestId = parseRequestId(requestIdValue);
    const ownerId = event.sender.id;
    if (chatOwners.get(ownerId)?.has(requestId)) {
      service.cancelChat(streamKey(ownerId, requestId));
    }
  });

  registerTrustedIpcHandler(
    'ai:turn:start',
    2,
    (event, requestIdValue: unknown, requestValue: unknown): void => {
      const requestId = parseRequestId(requestIdValue);
      const request = parseAiTurnRequest(requestValue);
      if (!request) {
        refuse(event.sender, 'ai:turn:event', requestId, refusedRequest('turn', requestValue));
        return;
      }

      const sender = event.sender;
      const ownerId = sender.id;
      const key = streamKey(ownerId, requestId);
      watch(sender);
      claim(turnOwners, ownerId, requestId);
      const waiting = new Map<string, (result: AiTurnToolResult) => void>();
      toolCalls.set(key, waiting);

      service.startTurn(
        key,
        request,
        (turnEvent: AiTurnEvent) => {
          if (turnEvent.kind === 'done' || turnEvent.kind === 'error') {
            turnOwners.get(ownerId)?.delete(requestId);
            endTurn(key, false);
          }
          if (!sender.isDestroyed()) sender.send('ai:turn:event', { requestId, event: turnEvent });
        },
        // The tools live in the renderer: it holds the open document's unsaved
        // text, the workspace index and the storage provider.
        (call, signal) =>
          new Promise<AiTurnToolResult>((resolve) => {
            if (sender.isDestroyed() || !toolCalls.has(key)) {
              resolve({ text: 'The tool could not run: its window was closed.', isError: true });
              return;
            }
            const settle = (result: AiTurnToolResult) => {
              if (waiting.delete(call.callId)) resolve(result);
            };
            waiting.set(call.callId, settle);
            // The provider stopped waiting (its deadline, or the turn was
            // stopped): tell the renderer so the tool can stop too.
            signal.addEventListener(
              'abort',
              () => {
                if (!waiting.delete(call.callId)) return;
                if (!sender.isDestroyed()) {
                  sender.send('ai:turn:tool-cancel', { requestId, callId: call.callId });
                }
                resolve({ text: 'The tool was stopped before it finished.', isError: true });
              },
              { once: true },
            );
            sender.send('ai:turn:tool-call', { requestId, call });
          }),
      );
    },
  );

  registerTrustedIpcHandler(
    'ai:turn:tool-result',
    3,
    (event, requestIdValue: unknown, callIdValue: unknown, resultValue: unknown): void => {
      const requestId = parseRequestId(requestIdValue);
      const key = streamKey(event.sender.id, requestId);
      const settle =
        typeof callIdValue === 'string' ? toolCalls.get(key)?.get(callIdValue) : undefined;
      // Answered, timed out, or never asked: nobody is waiting, which is not an error.
      if (!settle) return;
      const result = parseAiTurnToolResult(resultValue);
      // A result that cannot cross is reported to the model as the failure it
      // is, instead of leaving the turn waiting for the call's deadline.
      settle(
        result ?? {
          text: 'The tool returned a result that was too large or malformed to deliver.',
          isError: true,
        },
      );
    },
  );

  registerTrustedIpcHandler('ai:turn:cancel', 1, (event, requestIdValue: unknown): void => {
    const requestId = parseRequestId(requestIdValue);
    const ownerId = event.sender.id;
    if (turnOwners.get(ownerId)?.has(requestId)) {
      service.cancelTurn(streamKey(ownerId, requestId));
    }
  });

  registerTrustedIpcHandler(
    'ai:modelInstall:start',
    2,
    (event, requestIdValue: unknown, modelIdValue: unknown): void => {
      const requestId = parseRequestId(requestIdValue);
      if (!isBoundedString(modelIdValue, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
        throw new Error('Invalid AI model id');
      }
      const sender = event.sender;
      const ownerId = sender.id;
      watch(sender);
      let ids = installOwners.get(ownerId);
      if (!ids) {
        ids = new Set();
        installOwners.set(ownerId, ids);
      }
      if (ids.has(requestId)) throw new Error('Duplicate AI model install id');
      ids.add(requestId);
      service.startModelInstall(
        streamKey(ownerId, requestId),
        modelIdValue,
        (installEvent: AiModelInstallEvent) => {
          if (installEvent.kind !== 'progress') installOwners.get(ownerId)?.delete(requestId);
          if (!sender.isDestroyed()) {
            sender.send('ai:modelInstall:event', { requestId, event: installEvent });
          }
        },
      );
    },
  );

  registerTrustedIpcHandler('ai:modelInstall:cancel', 1, (event, requestIdValue: unknown): void => {
    const requestId = parseRequestId(requestIdValue);
    const ownerId = event.sender.id;
    if (installOwners.get(ownerId)?.has(requestId)) {
      service.cancelModelInstall(streamKey(ownerId, requestId));
    }
  });

  if (images) registerImageIpc(images);

  function registerImageIpc(images: AiImageService): void {
    images.onAccess((access) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.isDestroyed()) win.webContents.send('ai:images:access', access);
      }
    });
    registerTrustedIpcHandler('ai:images:access', 0, () => images.access());
    registerTrustedIpcHandler('ai:images:requestAccess', 0, () => images.requestAccess());
    registerTrustedIpcHandler('ai:images:models', 0, () => images.models());
    registerTrustedIpcHandler('ai:images:styles', 0, () => images.styles());
    registerTrustedIpcHandler('ai:images:removeStyle', 1, (_event, value: unknown) => {
      if (!isAiImageModelId(value)) throw new Error('Invalid image style id');
      return images.removeStyle(value);
    });
    registerTrustedIpcHandler('ai:images:remove', 1, (_event, value: unknown) => {
      if (!isAiImageModelId(value)) throw new Error('Invalid image model id');
      return images.removeModel(value);
    });
    registerTrustedIpcHandler('ai:images:getPreferences', 0, () => images.getPreferences());
    registerTrustedIpcHandler('ai:images:setPreferences', 1, (_event, value: unknown) => {
      const patch = parseAiImagePreferencesPatch(value);
      if (!patch) throw new Error('Invalid image preferences');
      return images.setPreferences(patch);
    });

    registerTrustedIpcHandler(
      'ai:images:generate:start',
      2,
      (event, requestIdValue: unknown, requestValue: unknown): void => {
        const requestId = parseRequestId(requestIdValue);
        const request = parseAiImageRequest(requestValue);
        if (!request) throw new Error('Invalid image request');
        const sender = event.sender;
        const ownerId = sender.id;
        watch(sender);
        claim(renderOwners, ownerId, requestId);
        images.startGenerate(streamKey(ownerId, requestId), request, (imageEvent: AiImageEvent) => {
          if (imageEvent.kind !== 'progress') renderOwners.get(ownerId)?.delete(requestId);
          if (!sender.isDestroyed()) {
            sender.send('ai:images:generate:event', { requestId, event: imageEvent });
          }
        });
      },
    );
    registerTrustedIpcHandler('ai:images:generate:cancel', 1, (event, requestIdValue: unknown) => {
      const requestId = parseRequestId(requestIdValue);
      const ownerId = event.sender.id;
      if (renderOwners.get(ownerId)?.has(requestId)) {
        images.cancelGenerate(streamKey(ownerId, requestId));
      }
    });

    registerTrustedIpcHandler(
      'ai:images:install:start',
      2,
      (event, requestIdValue: unknown, modelIdValue: unknown): void => {
        const requestId = parseRequestId(requestIdValue);
        if (!isAiImageModelId(modelIdValue)) throw new Error('Invalid image model id');
        const sender = event.sender;
        const ownerId = sender.id;
        watch(sender);
        claim(imageInstallOwners, ownerId, requestId);
        images.startInstall(
          streamKey(ownerId, requestId),
          modelIdValue,
          (installEvent: AiImageInstallEvent) => {
            if (installEvent.kind !== 'progress') {
              imageInstallOwners.get(ownerId)?.delete(requestId);
            }
            if (!sender.isDestroyed()) {
              sender.send('ai:images:install:event', { requestId, event: installEvent });
            }
          },
        );
      },
    );
    registerTrustedIpcHandler('ai:images:install:cancel', 1, (event, requestIdValue: unknown) => {
      const requestId = parseRequestId(requestIdValue);
      const ownerId = event.sender.id;
      if (imageInstallOwners.get(ownerId)?.has(requestId)) {
        images.cancelInstall(streamKey(ownerId, requestId));
      }
    });
    registerTrustedIpcHandler(
      'ai:images:install-style:start',
      2,
      (event, requestIdValue: unknown, styleIdValue: unknown): void => {
        const requestId = parseRequestId(requestIdValue);
        if (!isAiImageModelId(styleIdValue)) throw new Error('Invalid image style id');
        const sender = event.sender;
        const ownerId = sender.id;
        watch(sender);
        claim(imageInstallOwners, ownerId, requestId);
        images.startStyleInstall(streamKey(ownerId, requestId), styleIdValue, (installEvent) => {
          if (installEvent.kind !== 'progress') {
            imageInstallOwners.get(ownerId)?.delete(requestId);
          }
          if (!sender.isDestroyed()) {
            sender.send('ai:images:install-style:event', { requestId, event: installEvent });
          }
        });
      },
    );
    registerTrustedIpcHandler(
      'ai:images:install-style:cancel',
      1,
      (event, requestIdValue: unknown) => {
        const requestId = parseRequestId(requestIdValue);
        const ownerId = event.sender.id;
        if (imageInstallOwners.get(ownerId)?.has(requestId)) {
          images.cancelInstall(streamKey(ownerId, requestId));
        }
      },
    );
  }
}
