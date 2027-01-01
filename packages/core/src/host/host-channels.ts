/**
 * The desktop host's IPC channels, as data (see `ipc-channels.ts`).
 *
 * Each namespace here is registered by one `packages/desktop/main/ipc-*.ts`
 * module with `handleTrustedChannel` and exposed by the preload with
 * `invoker`. A namespace not yet listed still pairs string literals by hand;
 * `packages/desktop/test/ipc-channel-table.test.ts` keeps the migrated ones
 * literal-free and names the rest.
 *
 * Imports come from the defining modules, not barrels, because the barrels
 * re-export modules that depend back on this one.
 */

import {
  parseFileSystemVersion,
  type FileSystemCreateDirectoryOptions,
  type FileSystemDirectorySnapshot,
  type FileSystemEntrySnapshot,
  type FileSystemFileRead,
  type FileSystemFileSnapshot,
  type FileSystemMoveOptions,
  type FileSystemProviderCapabilities,
  type FileSystemRemoveOptions,
  type FileSystemRemoveResult,
  type FileSystemSnapshot,
  type FileSystemVersion,
  type FileSystemWriteOptions,
} from '../filesystem/v2.js';
import { parseWorkspacePath, type WorkspacePath } from '../filesystem/workspace-path.js';
import type { DiagnosticEntry } from './diagnostics.js';
import {
  FILE_SYSTEM_TRANSFER_LIMITS,
  type HostFileSystemEnumerationStep,
  type HostFileSystemReadTransfer,
  type HostFileSystemV2OpenRequest,
  type HostFileSystemV2Result,
  type HostFileSystemV2WatchMessage,
} from './filesystem-v2.js';
import { hostChannel, hostEvent } from './ipc-channels.js';
import { HOST_WIRE_LIMITS, isBoundedString } from './wire-policy.js';

// ── Argument parsers ───────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/** A non-empty bounded identifier: workspace, provider instance, transfer, cursor. */
export function wireIdentifier(label: string) {
  return (value: unknown): string => {
    if (!isBoundedString(value, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
      throw new Error(`Invalid ${label}`);
    }
    return value;
  };
}

/** A canonical root-relative path; traversal, drive letters and control characters are refused. */
export function wireWorkspacePath(value: unknown): WorkspacePath {
  if (!isBoundedString(value, HOST_WIRE_LIMITS.pathCharacters)) {
    throw new Error('Invalid workspace path');
  }
  return parseWorkspacePath(value);
}

/** A workspace path that may be left off; absent means the root. */
export function wireOptionalWorkspacePath(value: unknown): WorkspacePath {
  return wireWorkspacePath(value === undefined ? '' : value);
}

/** A byte offset or size within one transfer. */
export function wireTransferSize(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > FILE_SYSTEM_TRANSFER_LIMITS.fileBytes
  ) {
    throw new Error('Invalid filesystem transfer size or offset (maximum 1 GiB).');
  }
  return value;
}

/**
 * Passed through for the handler to check, because its answer is a typed
 * result rather than a thrown error: byte payloads, whose size limit is
 * reported as `quota-exceeded`.
 */
export function wireCheckedByHandler(value: unknown): unknown {
  return value;
}

/** Bounded text, such as clipboard contents. */
export function wireText(limit: number, label: string) {
  return (value: unknown): string => {
    if (!isBoundedString(value, limit)) throw new Error(`Invalid ${label}`);
    return value;
  };
}

function wireVersion(value: unknown, nullable: boolean): FileSystemVersion | null | undefined {
  if (value === undefined || (nullable && value === null)) return value;
  if (!isBoundedString(value, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
    throw new Error('Invalid filesystem version');
  }
  return parseFileSystemVersion(value);
}

export function wireWriteOptions(value: unknown): FileSystemWriteOptions | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !hasOnlyKeys(value, ['mode', 'createParents', 'expectedVersion'])) {
    throw new Error('Invalid filesystem write options');
  }
  if (value.mode !== undefined && !['upsert', 'create', 'replace'].includes(String(value.mode))) {
    throw new Error('Invalid filesystem write mode');
  }
  if (value.createParents !== undefined && typeof value.createParents !== 'boolean') {
    throw new Error('Invalid filesystem createParents option');
  }
  const expectedVersion = wireVersion(value.expectedVersion, true);
  return {
    ...(typeof value.mode === 'string'
      ? { mode: value.mode as 'upsert' | 'create' | 'replace' }
      : {}),
    ...(typeof value.createParents === 'boolean' ? { createParents: value.createParents } : {}),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  };
}

export function wireCreateDirectoryOptions(
  value: unknown,
): FileSystemCreateDirectoryOptions | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !hasOnlyKeys(value, ['mode', 'createParents'])) {
    throw new Error('Invalid create-directory options');
  }
  if (value.mode !== undefined && value.mode !== 'ensure' && value.mode !== 'create') {
    throw new Error('Invalid create-directory mode');
  }
  if (value.createParents !== undefined && typeof value.createParents !== 'boolean') {
    throw new Error('Invalid filesystem createParents option');
  }
  return {
    ...(value.mode === 'ensure' || value.mode === 'create' ? { mode: value.mode } : {}),
    ...(typeof value.createParents === 'boolean' ? { createParents: value.createParents } : {}),
  };
}

export function wireRemoveOptions(value: unknown): FileSystemRemoveOptions | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !hasOnlyKeys(value, ['recursive', 'missing', 'expectedVersion'])) {
    throw new Error('Invalid filesystem remove options');
  }
  if (value.recursive !== undefined && typeof value.recursive !== 'boolean') {
    throw new Error('Invalid recursive option');
  }
  if (value.missing !== undefined && value.missing !== 'ignore' && value.missing !== 'error') {
    throw new Error('Invalid missing-entry option');
  }
  const expectedVersion = wireVersion(value.expectedVersion, false);
  return {
    ...(typeof value.recursive === 'boolean' ? { recursive: value.recursive } : {}),
    ...(value.missing === 'ignore' || value.missing === 'error' ? { missing: value.missing } : {}),
    ...(expectedVersion !== undefined && expectedVersion !== null ? { expectedVersion } : {}),
  };
}

export function wireMoveOptions(value: unknown): FileSystemMoveOptions | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !hasOnlyKeys(value, ['createParents', 'expectedVersion'])) {
    throw new Error('Invalid filesystem move options');
  }
  if (value.createParents !== undefined && typeof value.createParents !== 'boolean') {
    throw new Error('Invalid filesystem createParents option');
  }
  const expectedVersion = wireVersion(value.expectedVersion, false);
  return {
    ...(typeof value.createParents === 'boolean' ? { createParents: value.createParents } : {}),
    ...(expectedVersion !== undefined && expectedVersion !== null ? { expectedVersion } : {}),
  };
}

export function wireFileSystemOpenRequest(value: unknown): HostFileSystemV2OpenRequest {
  if (!isRecord(value) || !hasOnlyKeys(value, ['instanceId', 'providerId', 'label'])) {
    throw new Error('Invalid filesystem open request');
  }
  const instanceId = wireIdentifier('provider instance')(value.instanceId);
  const providerId = wireIdentifier('workspace')(value.providerId);
  if (!isBoundedString(value.label, HOST_WIRE_LIMITS.labelCharacters, 1)) {
    throw new Error('Invalid provider label');
  }
  return { instanceId, providerId, label: value.label };
}

const instance = wireIdentifier('provider instance');
const transfer = wireIdentifier('transfer');
const cursor = wireIdentifier('folder listing');
const subscription = wireIdentifier('watch subscription');
const workspace = wireIdentifier('workspace capability');
const path = wireWorkspacePath;

type Result<T> = HostFileSystemV2Result<T>;

// ── Channels ───────────────────────────────────────────────────────

/** `host.fsV2`: the one storage bridge. Results are typed envelopes, never thrown FsErrors. */
export const FILE_SYSTEM_V2_CHANNELS = {
  open: hostChannel('fs:v2:open', [wireFileSystemOpenRequest]).returns<
    Result<FileSystemProviderCapabilities>
  >(),
  stat: hostChannel('fs:v2:stat', [instance, path]).returns<
    Result<FileSystemEntrySnapshot | null>
  >(),
  readFile: hostChannel('fs:v2:readFile', [instance, path]).returns<
    Result<FileSystemFileRead | HostFileSystemReadTransfer | null>
  >(),
  readDirectory: hostChannel('fs:v2:readDirectory', [instance, path]).returns<
    Result<readonly FileSystemEntrySnapshot[]>
  >(),
  beginEnumerate: hostChannel('fs:v2:beginEnumerate', [instance, path]).returns<
    Result<HostFileSystemEnumerationStep>
  >(),
  continueEnumerate: hostChannel('fs:v2:continueEnumerate', [instance, cursor]).returns<
    Result<HostFileSystemEnumerationStep>
  >(),
  closeEnumerate: hostChannel('fs:v2:closeEnumerate', [instance, cursor]).returns<Result<null>>(),
  writeFile: hostChannel(
    'fs:v2:writeFile',
    [instance, path, wireCheckedByHandler, wireWriteOptions],
    1,
  ).returns<Result<FileSystemFileSnapshot>>(),
  createDirectory: hostChannel(
    'fs:v2:createDirectory',
    [instance, path, wireCreateDirectoryOptions],
    1,
  ).returns<Result<FileSystemDirectorySnapshot>>(),
  remove: hostChannel('fs:v2:remove', [instance, path, wireRemoveOptions], 1).returns<
    Result<FileSystemRemoveResult>
  >(),
  move: hostChannel('fs:v2:move', [instance, path, path, wireMoveOptions], 1).returns<
    Result<FileSystemEntrySnapshot>
  >(),
  snapshot: hostChannel('fs:v2:snapshot', [instance]).returns<Result<FileSystemSnapshot>>(),
  beginRead: hostChannel('fs:v2:beginRead', [instance, path]).returns<
    Result<HostFileSystemReadTransfer | null>
  >(),
  readChunk: hostChannel('fs:v2:readChunk', [instance, transfer, wireTransferSize]).returns<
    Result<ArrayBuffer>
  >(),
  beginWrite: hostChannel(
    'fs:v2:beginWrite',
    [instance, path, wireTransferSize, wireWriteOptions],
    1,
  ).returns<Result<string>>(),
  writeChunk: hostChannel('fs:v2:writeChunk', [
    instance,
    transfer,
    wireTransferSize,
    wireCheckedByHandler,
  ]).returns<Result<null>>(),
  finishWrite: hostChannel('fs:v2:finishWrite', [instance, transfer]).returns<
    Result<FileSystemFileSnapshot>
  >(),
  closeTransfer: hostChannel('fs:v2:closeTransfer', [instance, transfer]).returns<Result<null>>(),
  watchSubscribe: hostChannel('fs:v2:watchSubscribe', [instance, subscription]).returns<
    Result<null>
  >(),
  watchUnsubscribe: hostChannel('fs:v2:watchUnsubscribe', [instance, subscription]).returns<
    Result<null>
  >(),
  dispose: hostChannel('fs:v2:dispose', [instance]).returns<Result<null>>(),
} as const;

export const FILE_SYSTEM_V2_EVENTS = {
  /** main → renderer: ordered watch events and errors for one subscription. */
  watchMessage: hostEvent<HostFileSystemV2WatchMessage>('fs:v2:watchMessage'),
} as const;

/** `host.shell`: bounded operations over registered workspaces and safe URLs. */
export const SHELL_CHANNELS = {
  revealInFolder: hostChannel(
    'shell:revealInFolder',
    [workspace, wireOptionalWorkspacePath],
    1,
  ).returns<void>(),
  openWorkspaceFolder: hostChannel('shell:openWorkspaceFolder', [workspace]).returns<void>(),
  /** The URL is checked by `parseOpenExternalUrl` in the handler, which knows the policy. */
  openExternal: hostChannel('shell:openExternal', [wireCheckedByHandler]).returns<void>(),
} as const;

/** `host.clipboard`. */
export const CLIPBOARD_CHANNELS = {
  writeText: hostChannel('clipboard:writeText', [
    wireText(HOST_WIRE_LIMITS.documentCharacters, 'clipboard text'),
  ]).returns<void>(),
  writeWorkspacePath: hostChannel('clipboard:writeWorkspacePath', [
    workspace,
    wireWorkspacePath,
  ]).returns<void>(),
} as const;

/** `host.ffmpeg`: a bounded probe of the ffmpeg on PATH. */
export const FFMPEG_CHANNELS = {
  available: hostChannel('ffmpeg:available', []).returns<boolean>(),
  version: hostChannel('ffmpeg:version', []).returns<string | null>(),
} as const;

/** `host.diagnostics`: the local log. */
export const DIAGNOSTICS_CHANNELS = {
  revealLogs: hostChannel('diagnostics:revealLogs', []).returns<void>(),
} as const;

export const DIAGNOSTICS_EVENTS = {
  /** renderer → main, fire-and-forget; main re-parses with `parseDiagnosticEntry`. */
  log: hostEvent<DiagnosticEntry>('diagnostics:log'),
} as const;
