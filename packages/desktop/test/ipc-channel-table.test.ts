/**
 * Every desktop IPC channel is defined once, as data, in
 * `@bendyline/docblocks/host/ipc`, and main and the preload take its name
 * from there. A string literal naming a channel in either is a second copy
 * that can drift from the first, so none may exist.
 */

import { expect } from 'chai';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HOST_IPC_CHANNELS,
  HOST_IPC_EVENTS,
  TABLE_NAMESPACES,
} from '@bendyline/docblocks/host/ipc';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) return sources(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

/**
 * Any IPC registration, invoke, listener or send whose first argument is a
 * string literal (a call chained onto the next line included), and any
 * literal prefix handed to the app kit's AI bridge.
 */
const LITERAL_CHANNEL =
  /(?:registerTrustedIpcHandler|ipcMain\s*\.(?:handle|on|once|removeAllListeners)|ipcRenderer\s*\.(?:invoke|send|on|once|removeListener)|\bipc\s*\.(?:invoke|on|removeListener)|\.send)\(\s*'([^']+)'|channelPrefix:\s*'([^']+)'/g;

describe('desktop IPC channel table', () => {
  it('leaves no channel name as a string literal in main or the preload', () => {
    const offenders: string[] = [];
    for (const file of [
      ...sources(path.join(desktop, 'main')),
      ...sources(path.join(desktop, 'preload')),
    ]) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(LITERAL_CHANNEL)) {
        offenders.push(`${match[1] ?? match[2]} in ${path.relative(desktop, file)}`);
      }
    }
    expect(offenders).to.deep.equal([]);
  });

  it('covers every host namespace', () => {
    expect(TABLE_NAMESPACES).to.deep.equal([
      'ai',
      'clipboard',
      'diagnostics',
      'embeddings',
      'exports',
      'external',
      'ffmpeg',
      'fs',
      'git',
      'lifecycle',
      'menu',
      'notifications',
      'open',
      'shell',
      'speech',
      'tray',
      'updater',
      'workspaces',
    ]);
    expect(HOST_IPC_CHANNELS.length).to.be.greaterThan(100);
    // The app kit's bridge defines AI's own status, chat, turn and download events.
    expect(HOST_IPC_EVENTS.length).to.be.at.least(20);
  });
});
