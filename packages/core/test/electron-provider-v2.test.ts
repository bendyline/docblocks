import { expect } from 'chai';
import { ElectronFileSystemProvider } from '../src/filesystem/electron-provider.js';
import { ElectronFileSystemProviderV2 } from '../src/filesystem/electron-provider-v2.js';
import { FsError, serializeFsError } from '../src/filesystem/fs-error.js';
import { parseWorkspacePath } from '../src/filesystem/workspace-path.js';
import { parseFileSystemVersion, type FileSystemWatchEvent } from '../src/filesystem/v2.js';
import {
  ELECTRON_FILE_SYSTEM_V2_CAPABILITIES,
  FILE_SYSTEM_TRANSFER_LIMITS,
  type DocBlocksHostAPI,
  type DocBlocksHostFsV2API,
  type HostFileSystemV2WatchMessage,
} from '../src/host/index.js';

interface MockHostState {
  emitEvent(event: FileSystemWatchEvent): void;
  emitInvalidWatchError(error: unknown): void;
  disposes: number;
  unsubscribes: number;
}

function installHost(overrides: Partial<DocBlocksHostFsV2API> = {}): MockHostState {
  let listener: Parameters<DocBlocksHostFsV2API['onWatchMessage']>[0] | null = null;
  let watchedInstanceId = '';
  let watchedSubscriptionId = '';
  const state = { disposes: 0, unsubscribes: 0 };
  const defaults: DocBlocksHostFsV2API = {
    open: async () => ({ ok: true, value: ELECTRON_FILE_SYSTEM_V2_CAPABILITIES }),
    stat: async () => ({ ok: true, value: null }),
    readFile: async () => ({ ok: true, value: null }),
    readDirectory: async () => ({ ok: true, value: [] }),
    writeFile: async () => {
      throw new Error('Not implemented by mock');
    },
    createDirectory: async () => {
      throw new Error('Not implemented by mock');
    },
    remove: async () => {
      throw new Error('Not implemented by mock');
    },
    move: async () => {
      throw new Error('Not implemented by mock');
    },
    snapshot: async () => {
      throw new Error('Not implemented by mock');
    },
    watchSubscribe: async (instanceId, subscriptionId) => {
      watchedInstanceId = instanceId;
      watchedSubscriptionId = subscriptionId;
      return { ok: true, value: null };
    },
    watchUnsubscribe: async () => {
      state.unsubscribes += 1;
      return { ok: true, value: null };
    },
    dispose: async () => {
      state.disposes += 1;
      return { ok: true, value: null };
    },
    onWatchMessage(callback) {
      listener = callback;
      return () => {
        if (listener === callback) listener = null;
      };
    },
  };
  const fsV2 = { ...defaults, ...overrides };
  (globalThis as unknown as { docBlocksHost: DocBlocksHostAPI }).docBlocksHost = {
    fsV2,
  } as DocBlocksHostAPI;
  return {
    emitEvent(event) {
      listener?.({
        instanceId: watchedInstanceId,
        subscriptionId: watchedSubscriptionId,
        kind: 'event',
        event,
      });
    },
    emitInvalidWatchError(error) {
      listener?.({
        instanceId: watchedInstanceId,
        subscriptionId: watchedSubscriptionId,
        kind: 'error',
        error,
      } as unknown as HostFileSystemV2WatchMessage);
    },
    get unsubscribes() {
      return state.unsubscribes;
    },
    get disposes() {
      return state.disposes;
    },
  };
}

function clearHost(): void {
  delete (globalThis as { docBlocksHost?: unknown }).docBlocksHost;
}

describe('ElectronFileSystemProviderV2', () => {
  afterEach(clearHost);

  it('opens with a workspace capability and never sends an absolute root', async () => {
    let request: Parameters<DocBlocksHostFsV2API['open']>[0] | null = null;
    installHost({
      open: async (value) => {
        request = value;
        return { ok: true, value: ELECTRON_FILE_SYSTEM_V2_CAPABILITIES };
      },
    });
    const provider = new ElectronFileSystemProviderV2(
      'workspace-capability',
      'Workspace',
      'C:\\private\\documents',
    );

    await provider.stat(parseWorkspacePath('/note.md'));

    expect(request).to.include({ providerId: 'workspace-capability', label: 'Workspace' });
    expect(request).not.to.have.property('rootPath');
    await provider.dispose();
  });

  it('rehydrates a serialized transport failure as FsError', async () => {
    installHost({
      stat: async () => ({
        ok: false,
        error: serializeFsError(
          new FsError('permission-denied', 'No access.', {
            operation: 'stat',
            path: 'secret.md',
          }),
        ),
      }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    let failure: unknown;
    try {
      await provider.stat(parseWorkspacePath('/secret.md'));
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(FsError);
    expect((failure as FsError).code).to.equal('permission-denied');
    expect((failure as FsError).path).to.equal('secret.md');
    await provider.dispose();
  });

  it("rejects oversized files before opening the bridge and measures only a view's bytes", async () => {
    let opens = 0;
    let writes = 0;
    installHost({
      open: async () => {
        opens += 1;
        return { ok: true, value: ELECTRON_FILE_SYSTEM_V2_CAPABILITIES };
      },
      writeFile: async (_instanceId, path, data) => {
        writes += 1;
        expect(Array.from(new Uint8Array(data as ArrayBuffer))).to.deep.equal([7, 8]);
        return {
          ok: true,
          value: {
            kind: 'file',
            path,
            name: 'recording.webm',
            size: 2,
            version: parseFileSystemVersion('saved'),
            lastModified: new Date(0).toISOString(),
          },
        };
      },
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    const recordingPath = parseWorkspacePath('/recording.webm');
    const recording = new Uint8Array(FILE_SYSTEM_TRANSFER_LIMITS.fileBytes + 1);
    for (const payload of [recording, recording.buffer]) {
      const failure = await expectRejected(
        provider.writeFile(recordingPath, payload),
        'quota-exceeded',
      );
      expect(failure.operation).to.equal('write');
      expect(failure.path).to.equal('recording.webm');
      expect(failure.retryable).to.equal(false);
      expect(failure.message).to.include('file size limit');
    }
    expect(opens).to.equal(0);
    expect(writes).to.equal(0);

    recording.set([7, 8], 4);
    expect((await provider.writeFile(recordingPath, recording.subarray(4, 6))).size).to.equal(2);
    expect(opens).to.equal(1);
    expect(writes).to.equal(1);
    await provider.dispose();
    await expectRejected(provider.writeFile(recordingPath, recording), 'disposed');
  });

  it('transfers owned bytes in bounded chunks and reassembles a file for reopening', async () => {
    const size = FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes + 3;
    const source = new Uint8Array(size).fill(7);
    const saved = new Uint8Array(size);
    const file = {
      kind: 'file' as const,
      path: parseWorkspacePath('recording.webm'),
      name: 'recording.webm',
      size,
      version: parseFileSystemVersion('recorded'),
      lastModified: new Date(0).toISOString(),
    };
    const events: string[] = [];
    installHost({
      beginWrite: async (_instance, path, declared, options) => {
        expect(path).to.equal(file.path);
        expect(declared).to.equal(size);
        expect(options).to.deep.equal({ mode: 'create' });
        source.fill(99);
        return { ok: true, value: 'upload' };
      },
      writeChunk: async (_instance, id, offset, data) => {
        expect(id).to.equal('upload');
        expect(data.byteLength).to.be.at.most(FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes);
        saved.set(new Uint8Array(data as ArrayBuffer), offset);
        events.push(`chunk:${offset}`);
        return { ok: true, value: null };
      },
      finishWrite: async () => {
        events.push('finish');
        return { ok: true, value: file };
      },
      closeTransfer: async (_instance, id) => {
        events.push(`close:${id}`);
        return { ok: true, value: null };
      },
      stat: async () => {
        throw new Error('A read must not stat first');
      },
      readFile: async () => ({ ok: true, value: { transferId: 'download', entry: file } }),
      readChunk: async (_instance, _id, offset) => ({
        ok: true,
        value: saved.slice(offset, offset + FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes).buffer,
      }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    await provider.writeFile(file.path, source, { mode: 'create' });
    const read = await provider.readFile(file.path);
    expect(read?.entry).to.deep.equal(file);
    expect(new Uint8Array(read!.data).every((byte) => byte === 7)).to.equal(true);
    expect(events).to.deep.equal([
      'chunk:0',
      `chunk:${FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes}`,
      'finish',
      'close:upload',
      'close:download',
    ]);
    await provider.dispose();
  });

  it('closes a failed upload and never commits an incomplete recording', async () => {
    const events: string[] = [];
    installHost({
      beginWrite: async () => ({ ok: true, value: 'upload' }),
      writeChunk: async () => ({
        ok: false,
        error: serializeFsError(new FsError('quota-exceeded', 'Disk full.')),
      }),
      finishWrite: async () => {
        throw new Error('Must not commit');
      },
      closeTransfer: async () => {
        events.push('close');
        return { ok: true, value: null };
      },
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    await expectRejected(
      provider.writeFile(
        parseWorkspacePath('recording.webm'),
        new Uint8Array(FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes + 1),
      ),
      'quota-exceeded',
    );
    expect(events).to.deep.equal(['close']);
    await provider.dispose();
  });

  it('rejects a malformed download and releases its transfer', async () => {
    let closed = false;
    const file = {
      kind: 'file' as const,
      path: parseWorkspacePath('recording.webm'),
      name: 'recording.webm',
      size: FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes + 1,
      version: parseFileSystemVersion('recorded'),
      lastModified: new Date(0).toISOString(),
    };
    installHost({
      readFile: async () => ({ ok: true, value: { transferId: 'download', entry: file } }),
      readChunk: async () => ({ ok: true, value: new ArrayBuffer(0) }),
      closeTransfer: async () => {
        closed = true;
        return { ok: true, value: null };
      },
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    await expectRejected(provider.readFile(file.path), 'io');
    expect(closed).to.equal(true);
    await provider.dispose();
  });

  it('reads a small file in exactly one host call', async () => {
    const file = {
      kind: 'file' as const,
      path: parseWorkspacePath('note.md'),
      name: 'note.md',
      size: 7,
      version: parseFileSystemVersion('small'),
      lastModified: new Date(0).toISOString(),
    };
    const calls: string[] = [];
    installHost({
      stat: async () => {
        calls.push('stat');
        return { ok: true, value: file };
      },
      readFile: async () => {
        calls.push('readFile');
        return {
          ok: true,
          value: { entry: file, data: new TextEncoder().encode('# Small').buffer },
        };
      },
      beginRead: async () => {
        calls.push('beginRead');
        throw new Error('Not expected');
      },
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    const read = await provider.readFile(file.path);
    expect(new TextDecoder().decode(read!.data)).to.equal('# Small');
    expect(calls).to.deep.equal(['readFile']);
    await provider.dispose();
  });

  it('rejects a read transfer from a host that cannot continue one', async () => {
    const file = {
      kind: 'file' as const,
      path: parseWorkspacePath('clip.webm'),
      name: 'clip.webm',
      size: FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes + 1,
      version: parseFileSystemVersion('large'),
      lastModified: new Date(0).toISOString(),
    };
    installHost({
      readFile: async () => ({ ok: true, value: { transferId: 'download', entry: file } }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    await expectRejected(provider.readFile(file.path), 'not-supported');
    await provider.dispose();
  });

  it('preserves the requested operation when the host bridge is unavailable', async () => {
    clearHost();
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    let failure: unknown;
    try {
      await provider.readFile(parseWorkspacePath('/note.md'));
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(FsError);
    expect((failure as FsError).code).to.equal('not-supported');
    expect((failure as FsError).operation).to.equal('read');
    await provider.dispose();
  });

  it('rejects structurally invalid bytes at the IPC boundary', async () => {
    installHost({
      readFile: async () => ({
        ok: true,
        value: {
          entry: {
            kind: 'file',
            path: parseWorkspacePath('/note.md'),
            name: 'note.md',
            size: 2,
            version: parseFileSystemVersion('v1'),
            lastModified: new Date(0).toISOString(),
          },
          data: new Uint8Array([1]).buffer,
        },
      }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    let failure: unknown;
    try {
      await provider.readFile(parseWorkspacePath('/note.md'));
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(FsError);
    expect((failure as FsError).code).to.equal('io');
    expect((failure as FsError).operation).to.equal('read');
    expect((failure as FsError).retryable).to.equal(false);
    await provider.dispose();
  });

  it('retries a retryable failed open and validates host capability agreement', async () => {
    let attempts = 0;
    const host = installHost({
      open: async () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            ok: false,
            error: serializeFsError(new FsError('busy', 'Try again.', { operation: 'stat' })),
          };
        }
        return { ok: true, value: ELECTRON_FILE_SYSTEM_V2_CAPABILITIES };
      },
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    const openFailure = await expectRejected(
      provider.readFile(parseWorkspacePath('/note.md')),
      'busy',
    );
    expect(openFailure.operation).to.equal('read');
    expect(await provider.stat(parseWorkspacePath('/note.md'))).to.equal(null);
    expect(attempts).to.equal(2);
    await provider.dispose();
    expect(host.disposes).to.equal(1);

    const incompatibleHost = installHost({
      open: async () => ({
        ok: true,
        value: { ...ELECTRON_FILE_SYSTEM_V2_CAPABILITIES, watch: false },
      }),
    });
    const incompatible = new ElectronFileSystemProviderV2(
      'incompatible',
      'Incompatible',
      '/tmp/incompatible',
    );
    let failure: unknown;
    try {
      await incompatible.stat(parseWorkspacePath('/note.md'));
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(FsError);
    expect((failure as FsError).code).to.equal('io');
    expect((failure as FsError).retryable).to.equal(false);
    await incompatible.dispose();
    expect(incompatibleHost.disposes).to.equal(1);
  });

  it('accepts the ordinal deterministic order emitted by provider backends', async () => {
    const modified = new Date(0).toISOString();
    const treeVersion = parseFileSystemVersion('tree-v1');
    const upperVersion = parseFileSystemVersion('upper-v1');
    const lowerVersion = parseFileSystemVersion('lower-v1');
    const upperPath = parseWorkspacePath('/Z.md');
    const lowerPath = parseWorkspacePath('/a.md');
    const upper = {
      kind: 'file' as const,
      path: upperPath,
      name: 'Z.md',
      size: 1,
      version: upperVersion,
      lastModified: modified,
    };
    const lower = {
      kind: 'file' as const,
      path: lowerPath,
      name: 'a.md',
      size: 1,
      version: lowerVersion,
      lastModified: modified,
    };
    installHost({
      readDirectory: async () => ({ ok: true, value: [upper, lower] }),
      snapshot: async () => ({
        ok: true,
        value: {
          version: treeVersion,
          entries: [
            {
              kind: 'directory',
              path: parseWorkspacePath('/'),
              name: '',
              size: null,
              version: treeVersion,
              lastModified: modified,
            },
            { ...upper, data: new Uint8Array([1]).buffer },
            { ...lower, data: new Uint8Array([2]).buffer },
          ],
        },
      }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    expect(
      (await provider.readDirectory(parseWorkspacePath('/'))).map((entry) => entry.name),
    ).to.deep.equal(['Z.md', 'a.md']);
    expect((await provider.snapshot()).entries.map((entry) => entry.path)).to.deep.equal([
      parseWorkspacePath('/'),
      upperPath,
      lowerPath,
    ]);
    await provider.dispose();
  });

  it('carries a listed file read issue across the host boundary and rejects malformed ones', async () => {
    const entry = {
      kind: 'file' as const,
      path: parseWorkspacePath('/locked.md'),
      name: 'locked.md',
      size: 4,
      version: parseFileSystemVersion('metadata-v1'),
      lastModified: new Date(0).toISOString(),
    };
    let readIssue: unknown = { code: 'io', message: 'UNKNOWN: unknown error, read' };
    installHost({
      readDirectory: async () => ({ ok: true, value: [{ ...entry, readIssue }] }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    const [listed] = await provider.readDirectory(parseWorkspacePath('/'));
    expect(listed?.kind === 'file' ? listed.readIssue : undefined).to.deep.equal({
      code: 'io',
      message: 'UNKNOWN: unknown error, read',
    });

    readIssue = { code: 'sync-client', message: 'held' };
    const failure = await provider
      .readDirectory(parseWorkspacePath('/'))
      .catch((error: unknown) => error);
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include('malformed');
    await provider.dispose();
  });

  it('carries the online-only flag across the host boundary and rejects other values', async () => {
    const entry = {
      kind: 'file' as const,
      path: parseWorkspacePath('/cloud.md'),
      name: 'cloud.md',
      size: 4,
      version: parseFileSystemVersion('metadata-v1'),
      lastModified: new Date(0).toISOString(),
    };
    let onlineOnly: unknown = true;
    installHost({
      readDirectory: async () => ({ ok: true, value: [{ ...entry, onlineOnly }] }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    const [listed] = await provider.readDirectory(parseWorkspacePath('/'));
    expect(listed?.kind === 'file' ? listed.onlineOnly : undefined).to.equal(true);

    onlineOnly = undefined;
    const [local] = await provider.readDirectory(parseWorkspacePath('/'));
    expect(local).to.not.have.property('onlineOnly');

    onlineOnly = 'yes';
    const failure = await provider
      .readDirectory(parseWorkspacePath('/'))
      .catch((error: unknown) => error);
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include('online-only');
    await provider.dispose();
  });

  it('bridges ordered watch events and uses awaitable unsubscribe', async () => {
    const host = installHost();
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    const events: string[] = [];
    const subscription = provider.watch((event) => events.push(event.type));
    await subscription.ready;

    host.emitEvent({
      sequence: 1,
      origin: 'external',
      type: 'created',
      kind: 'file',
      path: parseWorkspacePath('/note.md'),
      destinationPath: null,
      version: parseFileSystemVersion('v1'),
      previousVersion: null,
    });
    expect(events).to.deep.equal(['created']);

    await subscription.dispose();
    expect(subscription.closed).to.equal(true);
    expect(host.unsubscribes).to.equal(1);
    await provider.dispose();
  });

  it('routes invalid serialized watch errors as non-retryable transport errors', async () => {
    const host = installHost();
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
    const errors: FsError[] = [];
    const subscription = provider.watch(() => undefined, {
      onError: (error) => errors.push(error),
    });
    await subscription.ready;

    host.emitInvalidWatchError({ name: 'FsError', code: 'not-a-real-code' });
    expect(errors).to.have.length(1);
    expect(errors[0]).to.include({
      code: 'io',
      operation: 'watch',
      retryable: false,
    });

    await subscription.dispose();
    await provider.dispose();
  });

  it('disposes idempotently after open fails without issuing a phantom host dispose', async () => {
    const host = installHost({
      open: async () => ({
        ok: false,
        error: serializeFsError(
          new FsError('permission-denied', 'Workspace access was revoked.', {
            operation: 'stat',
          }),
        ),
      }),
    });
    const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');

    let failure: unknown;
    try {
      await provider.stat(parseWorkspacePath('/note.md'));
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(FsError);
    await provider.dispose();
    await provider.dispose();
    expect(host.disposes).to.equal(0);
  });

  it('exposes the v2 client through the legacy provider migration seam', () => {
    installHost();
    const legacy = new ElectronFileSystemProvider('workspace', 'Workspace', '/tmp/workspace');
    expect(legacy.v2).to.be.instanceOf(ElectronFileSystemProviderV2);
    expect(legacy.v2.capabilities.symlinkPolicy).to.equal('follow-contained');
  });

  describe('recursive metadata listing', () => {
    const at = (path: string, kind: 'file' | 'directory' = 'file') => ({
      kind,
      path: parseWorkspacePath(path),
      name: path.slice(path.lastIndexOf('/') + 1),
      size: kind === 'file' ? 1 : null,
      version: parseFileSystemVersion(`meta:${path}`),
      lastModified: new Date(0).toISOString(),
    });

    /** A host whose listing is `pages`, recording continue and close calls. */
    function pagedHost(pages: readonly (readonly unknown[])[], unreadable: string[][] = []) {
      const calls = { continued: 0, closed: [] as string[] };
      const step = (index: number) => ({
        ok: true as const,
        value: {
          cursor: index + 1 < pages.length ? `cursor-${index + 1}` : null,
          page: { entries: pages[index], unreadable: unreadable[index] ?? [] },
        },
      });
      installHost({
        beginEnumerate: async () => step(0) as never,
        continueEnumerate: async (_instance, cursor) => {
          calls.continued += 1;
          return step(Number(cursor.slice('cursor-'.length))) as never;
        },
        closeEnumerate: async (_instance, cursor) => {
          calls.closed.push(cursor);
          return { ok: true, value: null };
        },
      });
      return calls;
    }

    it('yields every page and reports unreadable folders', async () => {
      const calls = pagedHost(
        [
          [at('notes', 'directory'), at('a.md')],
          [at('notes/b.md'), at('locked', 'directory')],
        ],
        [[], ['locked']],
      );
      const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
      const paths: string[] = [];
      const unreadable: string[] = [];
      for await (const page of provider.enumerate!(parseWorkspacePath(''))) {
        paths.push(...page.entries.map((entry) => entry.path));
        unreadable.push(...page.unreadable);
      }
      expect(paths).to.deep.equal(['notes', 'a.md', 'notes/b.md', 'locked']);
      expect(unreadable).to.deep.equal(['locked']);
      expect(calls).to.deep.equal({ continued: 1, closed: [] });
      await provider.dispose();
    });

    it('closes the host listing when the consumer stops early', async () => {
      const calls = pagedHost([[at('a.md')], [at('b.md')], [at('c.md')]]);
      const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
      for await (const page of provider.enumerate!(parseWorkspacePath(''))) {
        expect(page.entries).to.have.length(1);
        break;
      }
      expect(calls.closed).to.deep.equal(['cursor-1']);
      await provider.dispose();
    });

    for (const [label, pages] of [
      ['an entry whose folder was never listed', [[at('ghost/a.md')]]],
      ['a path listed twice', [[at('a.md')], [at('a.md')]]],
      ['an entry outside the listed folder', [[at('other/a.md')]]],
    ] as const) {
      it(`rejects ${label}`, async () => {
        pagedHost(pages);
        const provider = new ElectronFileSystemProviderV2(
          'workspace',
          'Workspace',
          '/tmp/workspace',
        );
        const root = label === 'an entry outside the listed folder' ? 'notes' : '';
        const failure = await (async () => {
          for await (const _page of provider.enumerate!(parseWorkspacePath(root))) {
            // drain
          }
        })().catch((error: unknown) => error);
        expect(failure).to.be.instanceOf(FsError);
        expect((failure as FsError).code).to.equal('io');
        await provider.dispose();
      });
    }

    it('reports not-supported when the host bridge predates it', async () => {
      installHost();
      const provider = new ElectronFileSystemProviderV2('workspace', 'Workspace', '/tmp/workspace');
      const failure = await provider.enumerate!(parseWorkspacePath(''))
        .next()
        .catch((error: unknown) => error);
      expect(failure).to.be.instanceOf(FsError);
      expect((failure as FsError).code).to.equal('not-supported');
      await provider.dispose();
    });
  });
});

async function expectRejected(promise: Promise<unknown>, code: FsError['code']): Promise<FsError> {
  let failure: unknown;
  try {
    await promise;
  } catch (error: unknown) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(FsError);
  expect((failure as FsError).code).to.equal(code);
  return failure as FsError;
}
