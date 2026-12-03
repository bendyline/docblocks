/**
 * Permission checks for File System Access handles (`queryPermission` /
 * `requestPermission`, Chromium extensions to the standard handle API).
 *
 * Two rules keep these from stalling the app:
 *
 * - A check never waits indefinitely. Chrome has been seen leaving
 *   `queryPermission()` unsettled for a page whose folder grants lapsed, so a
 *   check that does not answer in time reports `'unanswered'`.
 * - A request is made only right after the person clicked or pressed a key.
 *   Without that activation the browser either refuses or parks a prompt the
 *   person may never see, and the caller waits on it forever. Callers that
 *   run on their own (startup, autosave, background readers) must check, not
 *   request, and offer the request from a click instead.
 */

export type HandlePermissionMode = 'read' | 'readwrite';

/**
 * What a check found. `'unsupported'`: the handle has no permission API (the
 * browser enforces access some other way, and the operation itself reports
 * any failure). `'unanswered'`: the browser did not answer in time.
 */
export type HandlePermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported' | 'unanswered';

/** How long a check may take before it counts as `'unanswered'`. */
export const HANDLE_PERMISSION_QUERY_TIMEOUT_MS = 3_000;

export interface HandlePermissionOptions {
  /** Overrides {@link HANDLE_PERMISSION_QUERY_TIMEOUT_MS} (tests). */
  readonly queryTimeoutMs?: number;
}

interface PermissionDescriptorLike {
  mode: HandlePermissionMode;
}

interface PermissionHandleLike {
  queryPermission?(descriptor: PermissionDescriptorLike): Promise<string>;
  requestPermission?(descriptor: PermissionDescriptorLike): Promise<string>;
}

/**
 * Whether the page has transient user activation: a click or key press just
 * happened, so the browser may show a permission prompt. Engines without the
 * User Activation API are assumed active, leaving the decision to the browser.
 */
export function hasTransientUserActivation(): boolean {
  const activation = (
    globalThis as { navigator?: { userActivation?: { readonly isActive?: boolean } } }
  ).navigator?.userActivation;
  return activation?.isActive ?? true;
}

/** Resolve with the promise's value, or `undefined` once `ms` pass first. */
function settleWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function isPermissionRefusal(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { readonly name?: unknown }).name;
  return name === 'NotAllowedError' || name === 'SecurityError';
}

function asPermissionHandle(handle: unknown): PermissionHandleLike {
  return (handle ?? {}) as PermissionHandleLike;
}

/** Check access without ever prompting. */
export async function queryHandlePermission(
  handle: unknown,
  mode: HandlePermissionMode,
  options: HandlePermissionOptions = {},
): Promise<HandlePermissionState> {
  const h = asPermissionHandle(handle);
  if (typeof h.queryPermission !== 'function') return 'unsupported';
  try {
    const state = await settleWithin(
      h.queryPermission({ mode }),
      options.queryTimeoutMs ?? HANDLE_PERMISSION_QUERY_TIMEOUT_MS,
    );
    if (state === undefined) return 'unanswered';
    return state === 'granted' || state === 'denied' ? state : 'prompt';
  } catch (error: unknown) {
    if (isPermissionRefusal(error)) return 'denied';
    throw error;
  }
}

/**
 * Make sure access is granted, asking only when the person just acted (see
 * {@link hasTransientUserActivation}). Resolves `true` when access is granted
 * or the handle has no permission API at all. The request itself is not
 * timed: once a prompt is showing, the person answers it in their own time.
 */
export async function requestHandlePermission(
  handle: unknown,
  mode: HandlePermissionMode,
  options: HandlePermissionOptions = {},
): Promise<boolean> {
  const h = asPermissionHandle(handle);
  const state = await queryHandlePermission(handle, mode, options);
  if (state === 'granted') return true;
  if (typeof h.requestPermission !== 'function') return state === 'unsupported';
  if (state === 'denied' || !hasTransientUserActivation()) return false;
  try {
    return (await h.requestPermission({ mode })) === 'granted';
  } catch (error: unknown) {
    if (isPermissionRefusal(error)) return false;
    throw error;
  }
}
