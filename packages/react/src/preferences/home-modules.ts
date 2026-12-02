/**
 * Whether Home's Modules section is closed. Open by default; only a closed
 * section is remembered.
 *
 * Stored per browser profile, like the other app preferences. Anything else
 * stored reads as open.
 */

const STORAGE_KEY = 'docblocks:homeModulesCollapsed';

export function loadHomeModulesCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

export function saveHomeModulesCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(STORAGE_KEY, 'collapsed');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore unavailable storage
  }
}
