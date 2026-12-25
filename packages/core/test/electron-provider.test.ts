/**
 * Unit tests for ElectronFileSystemProvider, the text facade kept for the
 * published `filesystem/electron` entry.
 *
 * It has no bridge of its own: every call goes through the host's `fsV2`
 * transport. A mock transport on `globalThis.docBlocksHost` records what the
 * facade asks of it.
 */

import { expect } from 'chai';
import {
  ElectronFileSystemProvider,
  ElectronFileSystemProviderV2,
  isElectronHost,
} from '@bendyline/docblocks/filesystem';
import {
  parseFileSystemVersion,
  type FileSystemFileSnapshot,
} from '@bendyline/docblocks/filesystem';
import {
  ELECTRON_FILE_SYSTEM_V2_CAPABILITIES,
  type DocBlocksHostAPI,
  type DocBlocksHostFsV2API,
} from '@bendyline/docblocks/host';

const ENV = {
  surface: 'electron',
  surfaceLabel: 'desktop',
  platform: 'darwin',
  appVersion: '0.0.0-test',
  isDev: true,
} as const;

function file(path: string, size: number, version: string): FileSystemFileSnapshot {
  return {
    kind: 'file',
    path,
    name: path.split('/').pop()!,
    size,
    version: parseFileSystemVersion(version),
    lastModified: new Date(0).toISOString(),
  } as FileSystemFileSnapshot;
}

function installHost(overrides: Partial<DocBlocksHostFsV2API>): { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const record =
    (name: string, value: unknown) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args.slice(1)]);
      return { ok: true, value };
    };
  const fsV2 = {
    open: async () => ({ ok: true, value: ELECTRON_FILE_SYSTEM_V2_CAPABILITIES }),
    stat: record('stat', null),
    readFile: record('readFile', null),
    readDirectory: record('readDirectory', []),
    writeFile: record('writeFile', file('note.md', 2, 'w1')),
    createDirectory: record('createDirectory', null),
    remove: record('remove', { removed: true, version: parseFileSystemVersion('r1') }),
    move: record('move', null),
    snapshot: record('snapshot', null),
    watchSubscribe: record('watchSubscribe', null),
    watchUnsubscribe: record('watchUnsubscribe', null),
    dispose: record('dispose', null),
    onWatchMessage: () => () => undefined,
    ...overrides,
  } as DocBlocksHostFsV2API;
  (globalThis as unknown as { docBlocksHost: Partial<DocBlocksHostAPI> }).docBlocksHost = {
    // A host is recognised by the environment it declares, not by duck-typing.
    env: ENV,
    fsV2,
  };
  return { calls };
}

function clearHost(): void {
  delete (globalThis as { docBlocksHost?: unknown }).docBlocksHost;
}

describe('ElectronFileSystemProvider', () => {
  afterEach(clearHost);

  it('isElectronHost() follows the environment the host declares', () => {
    expect(isElectronHost()).to.equal(false);
    installHost({});
    expect(isElectronHost()).to.equal(true);
  });

  it('keeps its root path and exposes the Electron v2 client', () => {
    installHost({});
    const provider = new ElectronFileSystemProvider('ws-1', 'Docs', '/Users/me/docs');
    expect(provider.getRootPath()).to.equal('/Users/me/docs');
    expect(provider.v2).to.be.instanceOf(ElectronFileSystemProviderV2);
    expect(provider.v2.capabilities.symlinkPolicy).to.equal('follow-contained');
  });

  it('reads text through fsV2 in one call with the canonical path', async () => {
    const note = file('notes/a.md', 7, 'v1');
    const { calls } = installHost({
      readFile: async (_instance, path) => {
        calls.push(['readFile', path]);
        return {
          ok: true,
          value: { entry: note, data: new TextEncoder().encode('# Hello').buffer },
        };
      },
    });
    const provider = new ElectronFileSystemProvider('ws-1', 'Docs', '/root');
    expect(await provider.readFile('/notes/a.md')).to.equal('# Hello');
    expect(calls).to.deep.equal([['readFile', 'notes/a.md']]);
  });

  it('writes text as bytes and creates missing parents', async () => {
    const written: unknown[][] = [];
    installHost({
      writeFile: async (_instance, path, data, options) => {
        written.push([path, new TextDecoder().decode(data as ArrayBuffer), options]);
        return { ok: true, value: file(path, 2, 'w1') };
      },
    });
    const provider = new ElectronFileSystemProvider('ws-1', 'Docs', '/root');
    await provider.writeFile('/a/b.md', 'hi');
    expect(written).to.deep.equal([['a/b.md', 'hi', { createParents: true }]]);
  });

  it('commits only over the expected text, and reports the external text on conflict', async () => {
    let stored = 'theirs';
    let version = 'v1';
    const writes: unknown[] = [];
    installHost({
      readFile: async (_instance, path) => ({
        ok: true,
        value: {
          entry: file(path, new TextEncoder().encode(stored).byteLength, version),
          data: new TextEncoder().encode(stored).buffer,
        },
      }),
      writeFile: async (_instance, path, data, options) => {
        writes.push(options);
        stored = new TextDecoder().decode(data as ArrayBuffer);
        version = 'v2';
        return { ok: true, value: file(path, stored.length, version) };
      },
    });
    const provider = new ElectronFileSystemProvider('ws-1', 'Docs', '/root');
    expect(await provider.commitFile('note.md', 'mine', 'base')).to.deep.equal({
      status: 'conflict',
      content: 'theirs',
      version: 'v1',
    });
    expect(writes).to.deep.equal([]);
    expect(await provider.commitFile('note.md', 'mine', 'theirs')).to.deep.equal({
      status: 'committed',
      version: 'v2',
    });
    expect(writes).to.deep.equal([{ createParents: true, expectedVersion: 'v1' }]);
  });

  it('deletes recursively and ignores what is already gone', async () => {
    const { calls } = installHost({});
    const provider = new ElectronFileSystemProvider('ws-1', 'Docs', '/root');
    await provider.delete('/old');
    expect(calls).to.deep.equal([['remove', 'old', { recursive: true, missing: 'ignore' }]]);
  });

  it('implements every FileSystemProvider method', () => {
    installHost({});
    const provider = new ElectronFileSystemProvider('id', 'label', '/r');
    for (const method of [
      'readFile',
      'writeFile',
      'commitFile',
      'delete',
      'rename',
      'readDirectory',
      'exists',
      'createDirectory',
      'stat',
      'readBinary',
      'writeBinary',
    ] as const) {
      expect(provider[method], method).to.be.a('function');
    }
  });

  it('fails with a typed error when no host is installed', async () => {
    const provider = new ElectronFileSystemProvider('id', 'label', '/r');
    let failure: unknown;
    try {
      await provider.readFile('/x.md');
    } catch (error: unknown) {
      failure = error;
    }
    expect((failure as { code?: string }).code).to.equal('not-supported');
  });
});
