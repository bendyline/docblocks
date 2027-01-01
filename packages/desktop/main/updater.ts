/**
 * Auto-updater wiring.
 *
 * electron-updater with the GitHub provider (configured in
 * electron-builder.yml) downloads differential updates from
 * bendyline/docblocks releases and applies them on quit. In dev or when
 * running from an unsigned build, the updater disables itself
 * gracefully. Windows runs WindowsUpdater (updater-windows.ts), which follows
 * the feed for the machine's architecture.
 *
 * The renderer sees status events via `docblocksHost.updater.onStatus`
 * and can call `quitAndInstall` once a `'downloaded'` status arrives.
 */

import { app, BrowserWindow, dialog } from 'electron';
import pkg, { type AppUpdater, type UpdateInfo } from 'electron-updater';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  UpdateCheckResult,
  UpdateInstallResult,
  UpdaterStatus,
} from '@bendyline/docblocks/host';
import { handleTrustedChannel } from './ipc-authority.js';
import { INTEL_MAC_FINAL_NOTICE, isUnsupportedIntelMac } from './intel-mac-final.js';
import { windowsUpdateChannel } from './updater-feed.js';
import { createUpdaterLog } from './updater-log.js';
import {
  classifyUpdateCheck,
  failedUpdateCheck,
  releaseUrlFor,
  updaterStatusForError,
  type UpdaterActivity,
} from './updater-result.js';
import { verifyWindowsUpdateSignature } from './updater-signature.js';
import { WindowsUpdater } from './updater-windows.js';
import { UPDATER_CHANNELS, UPDATER_EVENTS } from '@bendyline/docblocks/host/ipc';

const { NsisUpdater } = pkg;

let updater: AppUpdater | undefined;
let updateDownloaded = false;
let updaterActivity: UpdaterActivity = 'idle';

/** electron-updater's updater for the platform; on Windows, the one that follows this architecture's feed. */
function getUpdater(): AppUpdater {
  updater ??=
    process.platform === 'win32'
      ? new WindowsUpdater(windowsUpdateChannel(process.arch, app.runningUnderARM64Translation))
      : pkg.autoUpdater;
  return updater;
}

/**
 * True in store-distributed builds (Mac App Store / Microsoft Store), where
 * the store delivers updates and the app must not self-update. Electron sets
 * `process.mas` / `process.windowsStore` only in those packaged variants, so
 * this is safe to call from any process.
 */
export function isStoreBuild(): boolean {
  return process.mas === true || process.windowsStore === true;
}

/**
 * True on an Intel Mac, which has reached its final DocBlocks version and must
 * not self-update. Rosetta-translated x64 builds still update to arm64.
 */
export function isFinalIntelMacBuild(): boolean {
  return isUnsupportedIntelMac({
    platform: process.platform,
    arch: process.arch,
    translated: app.runningUnderARM64Translation,
  });
}

async function showIntelMacFinalNotice(win: BrowserWindow | null): Promise<void> {
  const options = { type: 'info' as const, buttons: ['OK'], ...INTEL_MAC_FINAL_NOTICE };
  await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
}

/**
 * Tell an Intel Mac user once that this is their final version. A marker file,
 * not a settings field: older versions reject unknown settings keys, and a
 * manual downgrade must not cost the user their settings.
 */
export async function showIntelMacFinalNoticeOnce(win: BrowserWindow): Promise<void> {
  const marker = path.join(app.getPath('userData'), 'intel-mac-final-notice');
  try {
    await access(marker);
    return;
  } catch {
    // Not shown yet.
  }
  await showIntelMacFinalNotice(win);
  await writeFile(marker, `${app.getVersion()}\n`, 'utf8');
}

function releaseNotesOf(info: UpdateInfo): string | undefined {
  // electron-updater can return a string or an array of per-version objects.
  const notes = info.releaseNotes;
  if (!notes) return undefined;
  if (typeof notes === 'string') return notes;
  return notes.map((n) => `${n.version}\n${n.note ?? ''}`).join('\n\n');
}

function broadcast(status: UpdaterStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(UPDATER_EVENTS.status.name, status);
  }
}

export function initAutoUpdater(): void {
  // Defensive: the store delivers updates for these builds, and Intel Macs have
  // no further updates. main.ts already guards this call, but never let the
  // GitHub updater run in either case.
  if (isStoreBuild() || isFinalIntelMacBuild()) return;

  const autoUpdater = getUpdater();
  // The renderer only ever sees generic failure copy; the raw detail lands here.
  const log = createUpdaterLog(app.getPath('logs'));
  autoUpdater.logger = log;
  // electron-updater's own Windows signature check times out after 20 s, which
  // a freshly downloaded combined installer can exceed. See updater-signature.ts.
  if (autoUpdater instanceof NsisUpdater) {
    autoUpdater.verifyUpdateCodeSignature = verifyWindowsUpdateSignature;
  }

  autoUpdater.autoDownload = true;
  // Let the renderer drive installation — no silent quit-and-install on
  // app quit, since the renderer banner gives the user an explicit CTA.
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('checking-for-update', () => {
    updaterActivity = 'checking';
    broadcast({ kind: 'checking' });
  });
  autoUpdater.on('update-available', (info: UpdateInfo) => {
    updaterActivity = 'downloading';
    broadcast({
      kind: 'available',
      version: info.version,
      releaseNotes: releaseNotesOf(info),
      releaseUrl: releaseUrlFor(info.version),
    });
  });
  autoUpdater.on('update-not-available', () => {
    updaterActivity = 'idle';
    broadcast({ kind: 'not-available' });
  });
  autoUpdater.on('download-progress', (info) => {
    updaterActivity = 'downloading';
    broadcast({ kind: 'downloading', percent: info.percent });
  });
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    updaterActivity = 'idle';
    updateDownloaded = true;
    broadcast({
      kind: 'downloaded',
      version: info.version,
      releaseNotes: releaseNotesOf(info),
      releaseUrl: releaseUrlFor(info.version),
    });
  });
  autoUpdater.on('error', (err) => {
    const status = updaterStatusForError(updaterActivity, err);
    updaterActivity = 'idle';
    broadcast(status);
  });

  // Not checkForUpdatesAndNotify(): that variant pops a *native OS*
  // notification once the download finishes, which belongs to the
  // notify-and-quit-install flow `autoInstallOnAppQuit = false` just opted out
  // of. The 'update-downloaded' handler above already drives the in-app
  // restart banner, so the native toast would only compete with it.
  updaterActivity = 'checking';
  autoUpdater.checkForUpdates().catch((err) => {
    // electron-updater normally emits `error` before rejecting. Preserve the
    // same quiet fallback if a provider rejects without emitting the event.
    if (updaterActivity === 'checking') {
      updaterActivity = 'idle';
      broadcast({ kind: 'not-available' });
    }
    log.warn(
      `Initial update check failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    );
  });
}

export function registerUpdaterIpc(
  prepareForInstall: () => Promise<boolean> = async () => true,
): void {
  handleTrustedChannel(
    UPDATER_CHANNELS.checkForUpdates,
    async (event): Promise<UpdateCheckResult> => {
      // Store builds are updated by the store, not by electron-updater.
      if (isStoreBuild()) return { kind: 'store-managed' };
      // An explicit check on an Intel Mac gets the reason, not a failed download.
      if (isFinalIntelMacBuild()) {
        await showIntelMacFinalNotice(BrowserWindow.fromWebContents(event.sender));
        return { kind: 'not-available' };
      }
      updaterActivity = 'checking';
      try {
        const res = await getUpdater().checkForUpdates();
        return classifyUpdateCheck(app.getVersion(), res?.updateInfo.version);
      } catch (error: unknown) {
        const result = failedUpdateCheck(error);
        // A check failure is returned to the explicit caller for diagnostics,
        // but it is intentionally not promoted to an in-app alert.
        if (updaterActivity === 'checking') {
          updaterActivity = 'idle';
          broadcast({ kind: 'not-available' });
        }
        return result;
      }
    },
  );

  handleTrustedChannel(UPDATER_CHANNELS.getVersion, async (): Promise<string> => {
    return app.getVersion();
  });

  handleTrustedChannel(UPDATER_CHANNELS.quitAndInstall, async (): Promise<UpdateInstallResult> => {
    if (isStoreBuild() || !updateDownloaded) return 'not-ready';
    if (!(await prepareForInstall())) return 'cancelled';
    // Must fire on the next tick so the IPC round-trip completes before
    // the process exits; otherwise the renderer gets a connection error.
    setImmediate(() => getUpdater().quitAndInstall());
    return 'installing';
  });
}
