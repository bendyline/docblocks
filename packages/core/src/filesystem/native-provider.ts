/**
 * NativeFileSystemProvider — wraps the File System Access API
 * (window.showDirectoryPicker / FileSystemDirectoryHandle).
 *
 * Progressive enhancement: only available in browsers that support
 * the API (Chrome, Edge). Feature-detect with `isNativeFileSystemSupported()`.
 */

import { NativeFileSystemProviderV2 } from './native-provider-v2.js';
import { FileSystemTextFacade } from './text-facade.js';
import {
  queryHandlePermission,
  requestHandlePermission,
  type HandlePermissionOptions,
} from './handle-permission.js';

// ── Feature detection ──────────────────────────────────────────────

export function isNativeFileSystemSupported(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

// ── Handle persistence (IndexedDB, structured clone) ───────────────

const HANDLE_DB_NAME = 'docblocks-handles';
const HANDLE_STORE_NAME = 'directory-handles';

function openHandleDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(HANDLE_STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Persist a FileSystemDirectoryHandle so it survives page reloads. */
export async function storeDirectoryHandle(
  workspaceId: string,
  handle: FileSystemDirectoryHandle,
): Promise<void> {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
    tx.objectStore(HANDLE_STORE_NAME).put(handle, workspaceId);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/** Retrieve a previously stored handle. Returns null if not found. */
export async function loadDirectoryHandle(
  workspaceId: string,
): Promise<FileSystemDirectoryHandle | null> {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readonly');
    const req = tx.objectStore(HANDLE_STORE_NAME).get(workspaceId);
    req.onsuccess = () => {
      db.close();
      resolve(req.result ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

/** Remove a stored handle (e.g. when deleting a workspace). */
export async function removeDirectoryHandle(workspaceId: string): Promise<void> {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
    tx.objectStore(HANDLE_STORE_NAME).delete(workspaceId);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

// ── Helpers ────────────────────────────────────────────────────────

function errorName(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name?: unknown }).name)
    : undefined;
}

// ── Provider ───────────────────────────────────────────────────────

/**
 * The text facade over a folder the browser opened (`NativeFileSystemProviderV2`).
 * It once had its own text implementation beside the v2 one, a second write
 * path without v2's versions and locks; every operation now goes through v2.
 */
export class NativeFileSystemProvider extends FileSystemTextFacade<NativeFileSystemProviderV2> {
  public constructor(id: string, root: FileSystemDirectoryHandle) {
    super(new NativeFileSystemProviderV2(id, root));
  }
}

export async function openNativeFolder(): Promise<NativeFileSystemProvider> {
  if (!isNativeFileSystemSupported()) {
    throw new Error('File System Access API is not supported in this browser');
  }

  const handle = await (
    globalThis as unknown as {
      showDirectoryPicker: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker({ mode: 'readwrite' });
  const id = `native-${handle.name}-${Date.now()}`;
  await storeDirectoryHandle(id, handle);
  return new NativeFileSystemProvider(id, handle);
}

export interface RestoreNativeFolderOptions {
  /**
   * `false` never asks: the folder is returned only while the browser still
   * grants `mode` access (a grant kept for every visit, or one given earlier
   * in this session). Anything that runs without a click (startup, background
   * readers) must pass `false`. A prompting restore asks only right after a
   * click or key press; see {@link requestHandlePermission}.
   */
  readonly prompt?: boolean;
  /** Access a non-prompting restore requires. Defaults to `'read'`. */
  readonly mode?: 'read' | 'readwrite';
  /** Overrides how long a permission check may take (tests). */
  readonly queryTimeoutMs?: number;
}

/**
 * Why a folder workspace did not open. `needs-permission`: its browser grant
 * lapsed or the request was declined, and a click can ask again. `blocked`:
 * the person blocked access, so asking again shows nothing and only choosing
 * the folder again helps. `missing`: DocBlocks no longer holds a handle to
 * the folder (site data cleared, or the folder is gone).
 */
export type NativeFolderUnavailable = 'needs-permission' | 'blocked' | 'missing';

export type NativeFolderRestore =
  | { readonly kind: 'ready'; readonly provider: NativeFileSystemProvider }
  | { readonly kind: NativeFolderUnavailable };

/**
 * Restore a previously opened native folder from a persisted handle, saying
 * why when it cannot. Prompts like {@link restoreNativeFolder}.
 */
export async function tryRestoreNativeFolder(
  workspaceId: string,
  options: RestoreNativeFolderOptions = {},
): Promise<NativeFolderRestore> {
  const handle = await loadDirectoryHandle(workspaceId);
  if (!handle) return { kind: 'missing' };

  const permissionOptions =
    options.queryTimeoutMs === undefined ? {} : { queryTimeoutMs: options.queryTimeoutMs };
  const ready = (): NativeFolderRestore => ({
    kind: 'ready',
    provider: new NativeFileSystemProvider(workspaceId, handle),
  });
  try {
    if (options.prompt === false) {
      const state = await queryHandlePermission(handle, options.mode ?? 'read', permissionOptions);
      if (state === 'granted') return ready();
      return { kind: state === 'denied' ? 'blocked' : 'needs-permission' };
    }
    if (await requestHandlePermission(handle, 'readwrite', permissionOptions)) return ready();
    const after = await queryHandlePermission(handle, 'readwrite', permissionOptions);
    return { kind: after === 'denied' ? 'blocked' : 'needs-permission' };
  } catch (error: unknown) {
    if (errorName(error) === 'NotFoundError') return { kind: 'missing' };
    throw error;
  }
}

/**
 * Restore a previously opened native folder from a persisted handle.
 * Re-requests read/write permission (browser will show a prompt).
 * Returns null if the handle is not found or permission is denied; see
 * {@link tryRestoreNativeFolder} for why. See
 * {@link RestoreNativeFolderOptions.prompt} for restoring without asking.
 */
export async function restoreNativeFolder(
  workspaceId: string,
  options: RestoreNativeFolderOptions = {},
): Promise<NativeFileSystemProvider | null> {
  const restored = await tryRestoreNativeFolder(workspaceId, options);
  return restored.kind === 'ready' ? restored.provider : null;
}

/**
 * Point an existing folder workspace at a folder the person picks: after the
 * folder moved, or when the browser lost or blocked access to it. The
 * workspace keeps its id, so its pins, recent documents and settings carry
 * over. Picking grants access. Call it from a click; rejects with an
 * AbortError when the person cancels. Resolves with the picked folder's name.
 */
export async function chooseNativeFolderAgain(workspaceId: string): Promise<string> {
  if (!isNativeFileSystemSupported()) {
    throw new Error('File System Access API is not supported in this browser');
  }
  const handle = await (
    globalThis as unknown as {
      showDirectoryPicker: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker({ mode: 'readwrite' });
  await storeDirectoryHandle(workspaceId, handle);
  return handle.name;
}

/**
 * Ask again for read/write access to a folder workspace whose grant lapsed
 * while it was open, without building a new provider: browser grants belong
 * to the folder, so the provider already in use can write again once this
 * resolves `true`. Call it from a click.
 */
export async function requestNativeFolderAccess(
  workspaceId: string,
  options: HandlePermissionOptions = {},
): Promise<boolean> {
  const handle = await loadDirectoryHandle(workspaceId);
  if (!handle) return false;
  return requestHandlePermission(handle, 'readwrite', options);
}

/**
 * Whether a folder workspace's browser grant has lapsed, checked without
 * asking. A check the browser never answers counts as lapsed: asking again
 * from a click is the way through it. `false` when access is fine or the
 * folder's handle is gone.
 */
export async function nativeFolderAccessLapsed(
  workspaceId: string,
  options: HandlePermissionOptions = {},
): Promise<boolean> {
  const handle = await loadDirectoryHandle(workspaceId);
  if (!handle) return false;
  const state = await queryHandlePermission(handle, 'readwrite', options);
  return state === 'prompt' || state === 'denied' || state === 'unanswered';
}
