/**
 * An append-only text log in the OS logs folder that keeps one previous file.
 *
 * A packaged app discards `console`, so anything worth reading after the fact
 * goes here. Writes are synchronous and rare (failures, not traces), and a
 * failing write is dropped: logging must never break the work it describes.
 * Pure Node; no Electron import, so it is unit tested directly.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

export interface RotatingLogOptions {
  readonly file: string;
  readonly previousFile: string;
  /** Size past which the current file becomes the previous one. */
  readonly maxBytes?: number;
  readonly now?: () => Date;
}

export interface RotatingLog {
  /** Append one line: `<ISO time> <LEVEL> <text>`. Never throws. */
  write(level: string, text: string): void;
  readonly filePath: string;
}

const DEFAULT_MAX_BYTES = 1024 * 1024;

export function createRotatingLog(directory: string, options: RotatingLogOptions): RotatingLog {
  const filePath = path.join(directory, options.file);
  const previousPath = path.join(directory, options.previousFile);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const now = options.now ?? (() => new Date());
  let written = 0;

  const rotateIfFull = (): void => {
    try {
      if (statSync(filePath).size > maxBytes) {
        renameSync(filePath, previousPath);
        written = 0;
      }
    } catch {
      // No log yet, or the folder is unwritable; write() copes with both.
    }
  };

  try {
    mkdirSync(directory, { recursive: true });
  } catch {
    // An unwritable folder makes every write a no-op below.
  }
  rotateIfFull();

  return {
    filePath,
    write(level, text) {
      const line = `${now().toISOString()} ${level} ${text}\n`;
      try {
        // A session that writes a whole file's worth rotates without a restart.
        if (written > maxBytes) rotateIfFull();
        appendFileSync(filePath, line, 'utf8');
        written += Buffer.byteLength(line);
      } catch {
        // Logging must never break the operation it describes.
      }
    },
  };
}
