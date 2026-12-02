import type { Settings } from './settings-schema.js';
import {
  atomicWriteSettingsFile,
  readSettingsFileWithRecovery,
  type SettingsRecovery,
} from './settings-file.js';
import { SettingsWriteQueue } from './settings-write-queue.js';

/** Debounce window — how long to coalesce updateSettings calls. */
const DEBOUNCE_MS = 200;

/** One settings cache and disk queue per Electron user-data directory. */
export function createSettingsStore(settingsPath: () => string) {
  /** In-memory cache of the most recently computed settings. */
  let cachedSettings: Settings | null = null;
  let initialRead: Promise<Settings> | undefined;
  /** The settings snapshot awaiting flush to disk. */
  let pendingSettings: Settings | null = null;
  /** Timer for the debounced flush. */
  let flushTimer: NodeJS.Timeout | null = null;
  /** Recovery performed by the read that populated the cache, until reported. */
  let unreportedRecovery: SettingsRecovery | null = null;

  /**
   * Never throws. A broken settings file degrades to defaults so that launch can
   * continue — see `readSettingsFileWithRecovery` for how the original file is
   * treated. Callers that can reach the user should drain `takeSettingsRecovery`
   * afterwards so the degradation is surfaced rather than silently absorbed.
   */
  function readSettings(): Promise<Settings> {
    if (cachedSettings) return Promise.resolve(cachedSettings);
    return (initialRead ??= readSettingsFileWithRecovery(settingsPath())
      .then((result) => {
        if (result.recovery) unreportedRecovery = result.recovery;
        // An explicit replacement may already have arrived while reading.
        return (cachedSettings ??= result.settings ?? { workspaces: [] });
      })
      .finally(() => {
        initialRead = undefined;
      }));
  }

  /** Claim the pending recovery notice, if any. Reporting it is the caller's job. */
  function takeSettingsRecovery(): SettingsRecovery | null {
    const recovery = unreportedRecovery;
    unreportedRecovery = null;
    return recovery;
  }

  async function commit(snapshot: Settings): Promise<void> {
    await atomicWriteSettingsFile(settingsPath(), JSON.stringify(snapshot, null, 2));
  }

  const writeQueue = new SettingsWriteQueue(commit);

  function enqueuePending(): void {
    flushTimer = null;
    if (pendingSettings) {
      writeQueue.enqueue(pendingSettings);
      pendingSettings = null;
    }
  }

  /** Force an immediate synchronous-looking flush. Safe to call anywhere. */
  async function flushSettings(): Promise<void> {
    if (initialRead) await initialRead;
    if (flushTimer) clearTimeout(flushTimer);
    enqueuePending();
    await writeQueue.drain();
  }

  /** Replace the current settings and schedule a debounced flush. */
  async function writeSettings(settings: Settings): Promise<void> {
    cachedSettings = settings;
    pendingSettings = settings;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(enqueuePending, DEBOUNCE_MS);
  }

  /**
   * Read the current settings, apply `update`, and persist. The updater may
   * mutate the passed snapshot in place or return a fresh object.
   */
  async function updateSettings(update: (s: Settings) => Settings | void): Promise<Settings> {
    if (!cachedSettings) await readSettings();
    // Read the live cache after initialization. Apply and publish each intent
    // synchronously so the next updater sees its predecessor's changes.
    const draft = structuredClone(cachedSettings!);
    const next = update(draft) ?? draft;
    await writeSettings(next);
    return next;
  }

  return { readSettings, updateSettings, writeSettings, flushSettings, takeSettingsRecovery };
}
