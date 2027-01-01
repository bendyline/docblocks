/**
 * The desktop's local diagnostics: one rotating log for main and renderer.
 *
 * `noteSwallowed`/`reportDiagnostic` in any main module, and every entry a
 * renderer sends through `host.diagnostics.log`, land in `<logs>/main.log`
 * (Help › Show Log Files). Renderer entries are re-parsed and rate-limited
 * here, so a misbehaving page cannot flood the disk. Nothing is uploaded.
 */

import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import {
  parseDiagnosticEntry,
  reportDiagnostic,
  setDiagnosticsSink,
} from '@bendyline/docblocks/host';
import { DIAGNOSTICS_CHANNELS, DIAGNOSTICS_EVENTS } from '@bendyline/docblocks/host/ipc';

import { assertTrustedIpcSender, handleTrustedChannel } from './ipc-authority.js';
import { createRotatingLog } from './rotating-log.js';
import type { RecoveryAnswer, RecoveryQuestion } from './renderer-recovery.js';

export const MAIN_LOG_FILE = 'main.log';
export const PREVIOUS_MAIN_LOG_FILE = 'main.previous.log';

let installed = false;

/** Route this process's diagnostics to the log file. Call once, after app paths are final. */
export function installMainDiagnostics(): void {
  if (installed) return;
  installed = true;
  const log = createRotatingLog(app.getPath('logs'), {
    file: MAIN_LOG_FILE,
    previousFile: PREVIOUS_MAIN_LOG_FILE,
  });
  setDiagnosticsSink((entry) =>
    log.write(entry.level.toUpperCase(), `[${entry.scope}] ${entry.message}`),
  );
  reportDiagnostic('info', 'app.start', `DocBlocks ${app.getVersion()} on ${process.platform}`);
  // GPU, network and utility processes (the speech and search engines).
  app.on('child-process-gone', (_event, details) => {
    const name = details.serviceName || details.name || details.type;
    reportDiagnostic(
      details.reason === 'clean-exit' ? 'info' : 'warn',
      'process.gone',
      `${name}: ${details.reason} (exit code ${details.exitCode})`,
    );
  });
}

export function registerDiagnosticsIpc(): void {
  // Fire-and-forget from the renderer: no reply, and nothing it sends can fail main.
  ipcMain.on(DIAGNOSTICS_EVENTS.log.name, (event, value: unknown) => {
    try {
      assertTrustedIpcSender(event);
    } catch {
      return;
    }
    const entry = parseDiagnosticEntry(value);
    if (entry) reportDiagnostic(entry.level, `renderer.${entry.scope}`, entry.message);
  });
  handleTrustedChannel(DIAGNOSTICS_CHANNELS.revealLogs, () => revealLogs());
}

/** Open the logs folder in the system file manager. */
export async function revealLogs(): Promise<void> {
  const failure = await shell.openPath(app.getPath('logs'));
  if (failure) throw new Error(failure);
}

/** The questions `attachRendererRecovery` asks, as sheets on the affected window. */
export async function askRendererRecovery(
  win: BrowserWindow,
  question: RecoveryQuestion,
  signal: AbortSignal,
): Promise<RecoveryAnswer> {
  if (win.isDestroyed()) return 'wait';
  if (question === 'unresponsive') {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Wait', 'Reload'],
      defaultId: 0,
      cancelId: 0,
      title: 'DocBlocks is not responding',
      message: 'DocBlocks is not responding.',
      detail:
        'You can wait for it to finish, or reload the editor. Typing made before it stopped responding is kept and comes back after a reload.',
      signal,
    });
    return response === 1 ? 'reload' : 'wait';
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'error',
    buttons: ['Reload', 'Quit DocBlocks'],
    defaultId: 0,
    cancelId: 0,
    title: 'DocBlocks stopped unexpectedly',
    message: 'The editor stopped unexpectedly.',
    detail:
      'It stopped more than once in the last minute, so it was not restarted automatically. Unsaved typing is kept on this computer and comes back when the editor reloads. Help › Show Log Files has the details.',
    signal,
  });
  return response === 1 ? 'quit' : 'reload';
}
