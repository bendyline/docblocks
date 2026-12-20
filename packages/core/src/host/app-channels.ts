/**
 * Desktop IPC channels for the app-level host namespaces: workspaces,
 * updater, tray and menu, window lifecycle, OS open requests, single external
 * files, exports, notifications and the embedding model.
 *
 * Results are typed from the `DocBlocksHost*API` method each channel serves,
 * so the table cannot disagree with the contract. Where a handler already
 * validates an argument against state it owns (an export grant, an external
 * resource, a transfer), the table passes that argument through with
 * `wireCheckedByHandler` and checks only its presence; plain identifiers,
 * booleans and parsed records are validated here.
 */

import { parseEmbeddingsRequest, type DocBlocksHostEmbeddingsAPI } from './embeddings.js';
import { hostChannel, hostEvent } from './ipc-channels.js';
import {
  parseBadgeCount,
  parseHostReminders,
  type DocBlocksHostNotificationsAPI,
} from './notifications.js';
import type {
  DocBlocksHostExportAPI,
  DocBlocksHostExternalAPI,
  DocBlocksHostMenuAPI,
  DocBlocksHostUpdaterAPI,
  DocBlocksHostWorkspacesAPI,
  HostPinnedDocument,
  HostPrepareCloseRequest,
  HostPrepareCloseResult,
  MenuCommand,
  OpenRequest,
  UpdaterStatus,
} from './types.js';
import { wireCheckedByHandler, wireIdentifier } from './host-channels.js';

/** What a host API method resolves with. */
type Resolves<F> = F extends (...args: never[]) => Promise<infer T> ? T : never;

/** A parser for a value only a handler can judge, whose absence is still refused. */
const handlerChecks = wireCheckedByHandler;

export function wireBoolean(label: string) {
  return (value: unknown): boolean => {
    if (typeof value !== 'boolean') throw new Error(`Invalid ${label}`);
    return value;
  };
}

/** Adapt a core parser that answers null for anything it rejects. */
export function wireRequired<T>(parse: (value: unknown) => T | null, label: string) {
  return (value: unknown): T => {
    const parsed = parse(value);
    if (parsed === null) throw new Error(`Invalid ${label}`);
    return parsed;
  };
}

const workspace = wireIdentifier('workspace capability');

// ── workspaces ─────────────────────────────────────────────────────

type Workspaces = DocBlocksHostWorkspacesAPI;
export const WORKSPACES_CHANNELS = {
  list: hostChannel('workspaces:list', []).returns<Resolves<Workspaces['list']>>(),
  listMissing: hostChannel('workspaces:listMissing', []).returns<
    Resolves<NonNullable<Workspaces['listMissing']>>
  >(),
  getDefault: hostChannel('workspaces:getDefault', []).returns<
    Resolves<Workspaces['getDefault']>
  >(),
  pickFolder: hostChannel('workspaces:pickFolder', []).returns<
    Resolves<NonNullable<Workspaces['pickFolder']>>
  >(),
  register: hostChannel('workspaces:register', [workspace]).returns<void>(),
  unregister: hostChannel('workspaces:unregister', [workspace]).returns<void>(),
} as const;

// ── updater ────────────────────────────────────────────────────────

type Updater = DocBlocksHostUpdaterAPI;
export const UPDATER_CHANNELS = {
  checkForUpdates: hostChannel('updater:checkForUpdates', []).returns<
    Resolves<Updater['checkForUpdates']>
  >(),
  getVersion: hostChannel('updater:getVersion', []).returns<Resolves<Updater['getVersion']>>(),
  quitAndInstall: hostChannel('updater:quitAndInstall', []).returns<
    Resolves<Updater['quitAndInstall']>
  >(),
} as const;

export const UPDATER_EVENTS = {
  /** main → renderer: the updater moved to a new state. */
  status: hostEvent<UpdaterStatus>('updater:status'),
} as const;

// ── tray and menu ──────────────────────────────────────────────────

type Menu = DocBlocksHostMenuAPI;
export const TRAY_CHANNELS = {
  getEnabled: hostChannel('tray:getEnabled', []).returns<
    Resolves<NonNullable<Menu['getTrayEnabled']>>
  >(),
  setEnabled: hostChannel('tray:setEnabled', [wireBoolean('tray setting')]).returns<
    Resolves<NonNullable<Menu['setTrayEnabled']>>
  >(),
} as const;

export const MENU_EVENTS = {
  /** main → renderer: a native menu or tray item was chosen. */
  command: hostEvent<MenuCommand>('menu:command'),
  /** renderer → main: the pinned documents the tray offers; main re-parses them. */
  setPinnedDocuments: hostEvent<readonly HostPinnedDocument[]>('menu:setPinnedDocuments'),
} as const;

// ── window lifecycle ───────────────────────────────────────────────

export const LIFECYCLE_EVENTS = {
  /** main → renderer: save before the window closes, reloads or updates. */
  prepareClose: hostEvent<HostPrepareCloseRequest>('lifecycle:prepare-close'),
  /** renderer → main: the answer to one prepare-close request. */
  prepareCloseResult: hostEvent<{ requestId: string; result: HostPrepareCloseResult }>(
    'lifecycle:prepare-close-result',
  ),
  /** main → renderer: a close the renderer prepared for is not happening. */
  cancelClose: hostEvent<string>('lifecycle:cancel-close'),
  /** renderer → main: close this window through the guarded path. */
  requestWindowClose: hostEvent<void>('lifecycle:request-window-close'),
  /** main → renderer: the computer woke or unlocked; look again at what is shown. */
  resume: hostEvent<void>('lifecycle:resume'),
} as const;

export const OPEN_EVENTS = {
  /** main → renderer: the OS asked to open a file or deep link. */
  request: hostEvent<OpenRequest>('open:request'),
} as const;

// ── single external files ──────────────────────────────────────────

type External = DocBlocksHostExternalAPI;
export const EXTERNAL_CHANNELS = {
  readText: hostChannel('external:readText', [handlerChecks]).returns<
    Resolves<External['readText']>
  >(),
  readBinary: hostChannel('external:readBinary', [handlerChecks]).returns<
    Resolves<External['readBinary']>
  >(),
  readRelativeMedia: hostChannel('external:readRelativeMedia', [
    handlerChecks,
    handlerChecks,
  ]).returns<Resolves<NonNullable<External['readRelativeMedia']>>>(),
  writeText: hostChannel('external:writeText', [handlerChecks, handlerChecks]).returns<void>(),
  writeBinary: hostChannel('external:writeBinary', [handlerChecks, handlerChecks]).returns<void>(),
  commitText: hostChannel('external:commitText', [
    handlerChecks,
    handlerChecks,
    handlerChecks,
  ]).returns<Resolves<External['commitText']>>(),
  commitBinary: hostChannel('external:commitBinary', [
    handlerChecks,
    handlerChecks,
    handlerChecks,
  ]).returns<Resolves<External['commitBinary']>>(),
  revoke: hostChannel('external:revoke', [handlerChecks]).returns<void>(),
} as const;

// ── exports ────────────────────────────────────────────────────────

type Exports = DocBlocksHostExportAPI;
export const EXPORTS_CHANNELS = {
  openSaved: hostChannel('exports:openSaved', [handlerChecks, handlerChecks]).returns<void>(),
  resolveTarget: hostChannel('exports:resolveTarget', [handlerChecks, handlerChecks]).returns<
    Resolves<NonNullable<Exports['resolveTarget']>>
  >(),
  pickTarget: hostChannel('exports:pickTarget', [
    handlerChecks,
    handlerChecks,
    handlerChecks,
  ]).returns<Resolves<NonNullable<Exports['pickTarget']>>>(),
  save: hostChannel('exports:save', [
    handlerChecks,
    handlerChecks,
    handlerChecks,
    handlerChecks,
  ]).returns<Resolves<Exports['save']>>(),
  beginSave: hostChannel('exports:beginSave', [
    handlerChecks,
    handlerChecks,
    handlerChecks,
    handlerChecks,
  ]).returns<Resolves<NonNullable<Exports['beginSave']>>>(),
  writeChunk: hostChannel('exports:writeChunk', [
    handlerChecks,
    handlerChecks,
    handlerChecks,
  ]).returns<void>(),
  finishSave: hostChannel('exports:finishSave', [handlerChecks]).returns<
    Resolves<NonNullable<Exports['finishSave']>>
  >(),
  closeTransfer: hostChannel('exports:closeTransfer', [handlerChecks]).returns<void>(),
} as const;

// ── notifications ──────────────────────────────────────────────────

type Notifications = DocBlocksHostNotificationsAPI;
export const NOTIFICATIONS_CHANNELS = {
  status: hostChannel('notifications:status', []).returns<Resolves<Notifications['status']>>(),
  requestPermission: hostChannel('notifications:requestPermission', []).returns<
    Resolves<Notifications['requestPermission']>
  >(),
  syncReminders: hostChannel('notifications:syncReminders', [parseHostReminders]).returns<void>(),
  setBadge: hostChannel('notifications:setBadge', [parseBadgeCount]).returns<void>(),
} as const;

// ── embeddings ─────────────────────────────────────────────────────

type Embeddings = DocBlocksHostEmbeddingsAPI;
export const EMBEDDINGS_CHANNELS = {
  status: hostChannel('embeddings:status', []).returns<Resolves<Embeddings['status']>>(),
  embed: hostChannel('embeddings:embed', [
    wireRequired(parseEmbeddingsRequest, 'embedding request'),
  ]).returns<unknown>(),
  tokenizer: hostChannel('embeddings:tokenizer', []).returns<unknown>(),
} as const;
