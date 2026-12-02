/**
 * Persisted app settings — a small JSON file in Electron's userData.
 * Holds the list of registered workspace roots (so the fs whitelist can
 * be rebuilt on launch) and the user's chosen default folder path.
 *
 * Writes are:
 *   • **atomic** — we write to `settings.json.tmp` and then rename into
 *     place so a crash mid-write can never leave half a JSON file on disk
 *   • **debounced** — rapid updateSettings calls (rename workspace,
 *     register, etc.) collapse into a single disk flush
 *
 * Call flushSettings() from the main process's `before-quit` handler to
 * guarantee pending updates are committed before the app exits.
 */

import { app } from 'electron';
import path from 'node:path';
import { createSettingsStore } from './settings-store.js';

export type {
  PersistedAiSettings,
  PersistedExportTarget,
  PersistedExportTargetAccess,
  PersistedGitSettings,
  PersistedTraySettings,
  PersistedWorkspace,
  Settings,
} from './settings-schema.js';
export type { SettingsRecovery } from './settings-file.js';

export function settingsFilePath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export const { readSettings, updateSettings, writeSettings, flushSettings, takeSettingsRecovery } =
  createSettingsStore(settingsFilePath);
