/**
 * Whether workspace search covers every workspace on the device or only the
 * open one. Off by default: searching all of them opens each one's index,
 * which walks that workspace, so it waits until the person asks for it.
 *
 * Stored per browser profile, like the other app preferences.
 */

const STORAGE_KEY = 'docblocks:searchAllWorkspaces';

export function loadSearchAllWorkspaces(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function saveSearchAllWorkspaces(all: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, all ? 'on' : 'off');
  } catch {
    // ignore unavailable storage
  }
}
