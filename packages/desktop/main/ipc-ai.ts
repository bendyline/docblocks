/**
 * IPC for `DocBlocksHostAiAPI`.
 *
 * The app kit's bridge serves the AI core: status, preferences, models,
 * catalogs, chat and tool turns. It checks every sender, parses every
 * argument, scopes streams to the renderer that started them, and cancels a
 * renderer's streams when it reloads, navigates, crashes or closes. DocBlocks
 * adds what is its own: the device check, the fact check, and image
 * generation, which keep the same rules here.
 */

import path from 'node:path';
import { BrowserWindow, app, ipcMain } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import {
  isAiImageModelId,
  parseAiFactCheckRequest,
  parseAiImagePreferencesPatch,
  parseAiImageRequest,
} from '@bendyline/docblocks/host';
import type { AiImageEvent, AiImageInstallEvent } from '@bendyline/docblocks/host';
import { registerAiHostIpc, type IpcMainLike } from '@bendyline/gezel-app-kit/electron-main';

import { assertTrustedIpcSender, registerTrustedIpcHandler } from './ipc-authority.js';
import { OwnerOnlyFileCredentialStore } from './ai/ai-credentials.js';
import { refusedRequest } from './ai/ai-errors.js';
import { createDocBlocksAiHost, type DocBlocksAiHost } from './ai/ai-host.js';
import { createSettingsAiPreferenceStore } from './ai/ai-preferences.js';
import { AiImageService } from './ai/ai-image-service.js';
import { automationDeviceFit } from './ai/ai-device.js';
import { automationRequested } from './automation-hooks.js';
import { checkFacts } from './ai/fact-check.js';
import { GezelConnector } from './ai/gezel-connector.js';
import { resolveGezelNativeHost } from './ai/gezel-native-host.js';
import { imageGraphicsDriverBlock } from './ai/graphics-driver.js';
import { ImagePreferenceStore } from './ai/image-preferences.js';
import { readSettings, updateSettings } from './settings.js';

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export function createAiHost(): DocBlocksAiHost {
  const macAppStore = process.mas === true;
  const credentials = new OwnerOnlyFileCredentialStore(
    path.join(app.getPath('userData'), 'ai', 'gezel-credential.bin'),
  );
  return createDocBlocksAiHost({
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
export function createAiImageService(host: DocBlocksAiHost): AiImageService {
  // The driver cannot change under a running app (the message asks for a
  // restart), and access is asked often, so look once.
  let driverBlock: ReturnType<typeof imageGraphicsDriverBlock> | undefined;
  return new AiImageService({
    images: () => host.imageProvider(),
    status: () => host.status(),
    onStatus: (listener) => host.onStatus(listener),
    preferences: new ImagePreferenceStore(path.join(app.getPath('userData'), 'ai', 'images.json')),
    blocked: () =>
      driverBlock === undefined ? (driverBlock = imageGraphicsDriverBlock()) : driverBlock,
  });
}

function streamKey(ownerId: number, requestId: string): string {
  return `${ownerId}:${requestId}`;
}

/** Whether the kit's bridge may serve this sender: the main frame of DocBlocks' own page. */
function isTrustedSender(event: unknown): boolean {
  try {
    assertTrustedIpcSender(event as IpcMainInvokeEvent);
    return true;
  } catch {
    return false;
  }
}

function parseRequestId(value: unknown): string {
  if (typeof value !== 'string' || !REQUEST_ID.test(value)) {
    throw new Error('Invalid AI request id');
  }
  return value;
}

export function registerAiIpc(host: DocBlocksAiHost, images: AiImageService | null = null): void {
  registerAiHostIpc({
    host,
    ipcMain: ipcMain as unknown as IpcMainLike,
    isTrustedSender,
    renderers: () => BrowserWindow.getAllWindows().map((win) => win.webContents),
    channelPrefix: 'ai',
    // A request the page built wrong: log its shape (never its text) and say
    // so in DocBlocks' words.
    onRefused(kind, value) {
      const refusal = refusedRequest(kind, value);
      console.warn(refusal.log);
      return refusal.error;
    },
  });

  // Provider-free: asked while AI is off.
  registerTrustedIpcHandler('ai:deviceFit', 0, () => host.deviceFit());
  // Mechanical and provider-free: it works whatever the connection state.
  registerTrustedIpcHandler('ai:checkFacts', 1, (_event, value: unknown) => {
    const request = parseAiFactCheckRequest(value);
    if (!request) throw new Error('Invalid fact check request');
    return { ok: true, value: checkFacts(request) };
  });

  /** Live image requests per renderer, so cleanup can find them. */
  const renderOwners = new Map<number, Set<string>>();
  const imageInstallOwners = new Map<number, Set<string>>();
  const watched = new WeakSet<WebContents>();

  const release = (ownerId: number) => {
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

  const watch = (sender: WebContents) => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const ownerId = sender.id;
    sender.once('destroyed', () => release(ownerId));
    sender.on('render-process-gone', () => release(ownerId));
    // Main-frame navigations only; in-page navigations keep the document.
    sender.on('did-navigate', () => release(ownerId));
  };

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
