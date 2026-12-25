/**
 * Persistent updater log.
 *
 * electron-updater logs to `console` by default, which a packaged Windows or
 * macOS app discards, and updater-result.ts deliberately reduces failures to
 * generic copy. This keeps electron-updater's own log — including the raw
 * stack of every `error` event — in `<logs>/updater.log` so a failed update
 * can be diagnosed after the fact. On Windows that is
 * %APPDATA%\docblocks-desktop\logs\updater.log.
 */

import { format } from 'node:util';
import type { Logger } from 'electron-updater';

import { createRotatingLog } from './rotating-log.js';

export const UPDATER_LOG_FILE = 'updater.log';
export const PREVIOUS_UPDATER_LOG_FILE = 'updater.previous.log';

export function createUpdaterLog(directory: string, now: () => Date = () => new Date()): Logger {
  const log = createRotatingLog(directory, {
    file: UPDATER_LOG_FILE,
    previousFile: PREVIOUS_UPDATER_LOG_FILE,
    now,
  });
  return {
    info: (message?: unknown) => log.write('INFO', format(message)),
    warn: (message?: unknown) => log.write('WARN', format(message)),
    error: (message?: unknown) => log.write('ERROR', format(message)),
  };
}
