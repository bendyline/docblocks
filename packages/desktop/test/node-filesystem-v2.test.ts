import { expect } from 'chai';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FsError,
  parseWorkspacePath,
  type FileSystemWatchEvent,
} from '@bendyline/docblocks/filesystem';
import { HOST_WIRE_LIMITS } from '@bendyline/docblocks/host';
import { defineFileSystemProviderV2Conformance } from '../../core/test/helpers/filesystem-v2-conformance.js';
import { NodeWorkspaceFileSystemV2 } from '../main/node-workspace-filesystem-v2.js';
import { getWorkspaceRoots } from '../main/workspace-roots.js';
import type { WorkspaceWatcherEvent, WorkspaceWatcherHandle } from '../main/workspace-watchers.js';

const roots = getWorkspaceRoots();
const temporaryRoots: Array<{ id: string; path: string }> = [];
let providerSequence = 0;

class ControlledWatcher {
  private readonly eventListeners = new Set<
    (event: WorkspaceWatcherEvent) => void | Promise<void>
  >();
  private readonly errorListeners = new Set<(error: unknown) => void>();
  private readonly changeListeners = new Set<(path: string) => void>();

  public readonly handle: WorkspaceWatcherHandle;

  public constructor(
    ready: Promise<void> = Promise.resolve(),
    dispose: () => Promise<void> = async () => undefined,
  ) {
    this.handle = {
      ready,
      onChange: (listener) => addListener(this.changeListeners, listener),
      onEvent: (listener) => addListener(this.eventListeners, listener),
      onError: (listener) => addListener(this.errorListeners, listener),
      release: () => {
        void dispose();
      },
      dispose,
    };
  }

  public async emit(event: WorkspaceWatcherEvent): Promise<void> {
    for (const listener of [...this.changeListeners]) listener(event.path);
    await Promise.all([...this.eventListeners].map((listener) => listener(event)));
  }

  public get eventListenerCount(): number {
    return this.eventListeners.size;
  }
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function addListener<T, R>(listeners: Set<(value: T) => R>, listener: (value: T) => R) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

defineFileSystemProviderV2Conformance('Node workspace', async () => {
  providerSequence += 1;
  const id = `node-v2-${providerSequence}`;
  const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-'));
  temporaryRoots.push({ id, path: rootPath });
  roots.register(id, rootPath);
  const provider = new NodeWorkspaceFileSystemV2(id, 'Node v2', rootPath, roots);
  await provider.initialize();
  return provider;
});

after(async () => {
  for (const item of temporaryRoots) {
    roots.unregister(item.id);
    await fs.rm(item.path, { recursive: true, force: true });
  }
});

describe('NodeWorkspaceFileSystemV2 native boundary', () => {
  it('removes an empty directory without requiring recursive mode', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-empty-'));
    const id = `node-v2-empty-${++providerSequence}`;
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Empty directory test', rootPath, roots);
    try {
      await provider.initialize();
      const empty = parseWorkspacePath('/empty');
      await provider.createDirectory(empty);
      expect((await provider.remove(empty)).removed).to.equal(true);
      expect(await provider.stat(empty)).to.equal(null);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('returns a typed path-escape error for a symlink or junction ancestor', async () => {
    const container = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-link-'));
    const rootPath = path.join(container, 'workspace');
    const outside = path.join(container, 'outside');
    const id = `node-v2-link-${++providerSequence}`;
    await fs.mkdir(rootPath);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'secret.md'), 'outside');
    await fs.symlink(
      outside,
      path.join(rootPath, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Link test', rootPath, roots);
    try {
      await provider.initialize();
      let failure: unknown;
      try {
        await provider.readFile(parseWorkspacePath('/escape/secret.md'));
      } catch (error: unknown) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(FsError);
      expect((failure as FsError).code).to.equal('path-escape');
      expect((failure as FsError).operation).to.equal('read');

      failure = null;
      try {
        await provider.writeFile(
          parseWorkspacePath('/escape/new.md'),
          new TextEncoder().encode('must stay inside'),
          { createParents: true },
        );
      } catch (error: unknown) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(FsError);
      expect((failure as FsError).code).to.equal('path-escape');
      expect((failure as FsError).operation).to.equal('write');
      expect(await fs.readdir(outside)).to.deep.equal(['secret.md']);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(container, { recursive: true, force: true });
    }
  });

  it('rejects in-root symlink cycles and bounded snapshot overflows', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-budget-'));
    const id = `node-v2-budget-${++providerSequence}`;
    await fs.writeFile(path.join(rootPath, 'a.md'), 'a');
    await fs.writeFile(path.join(rootPath, 'b.md'), 'b');
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Traversal budget', rootPath, roots, {
      traversalEntryLimit: 2,
    });
    try {
      await provider.initialize();
      let failure: unknown;
      try {
        await provider.snapshot();
      } catch (error: unknown) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(FsError);
      expect((failure as FsError).code).to.equal('quota-exceeded');
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }

    const cycleRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-cycle-'));
    const cycleId = `node-v2-cycle-${++providerSequence}`;
    await fs.symlink(
      cycleRoot,
      path.join(cycleRoot, 'cycle'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    roots.register(cycleId, cycleRoot);
    const cycleProvider = new NodeWorkspaceFileSystemV2(
      cycleId,
      'Cycle boundary',
      cycleRoot,
      roots,
    );
    try {
      await cycleProvider.initialize();
      let failure: unknown;
      try {
        await cycleProvider.snapshot();
      } catch (error: unknown) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(FsError);
      expect((failure as FsError).code).to.equal('invalid-path');
    } finally {
      await cycleProvider.dispose();
      roots.unregister(cycleId);
      await fs.rm(cycleRoot, { recursive: true, force: true });
    }
  });

  it('derives metadata versions from file contents without returning payload bytes', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-metadata-'));
    const id = `node-v2-metadata-${++providerSequence}`;
    await fs.mkdir(path.join(rootPath, 'nested'));
    await fs.writeFile(path.join(rootPath, 'note.md'), 'note');
    await fs.writeFile(path.join(rootPath, 'nested', 'child.md'), 'child');
    roots.register(id, rootPath);
    let payloadOpens = 0;
    const provider = new NodeWorkspaceFileSystemV2(id, 'Metadata scan', rootPath, roots, {
      openReadableFile: async (absolutePath) => {
        payloadOpens += 1;
        const handle = await fs.open(absolutePath, 'r');
        return {
          stat: () => handle.stat({ bigint: true }),
          readFile: () => handle.readFile(),
          close: () => handle.close(),
        };
      },
    });
    try {
      await provider.initialize();
      await provider.stat(parseWorkspacePath('/'));
      await provider.stat(parseWorkspacePath('/nested'));
      const listed = await provider.readDirectory(parseWorkspacePath('/'));
      expect(payloadOpens).to.be.greaterThan(0);
      expect(listed.every((entry) => !('data' in entry))).to.equal(true);

      const opensAfterMetadata = payloadOpens;
      await provider.readFile(parseWorkspacePath('/note.md'));
      expect(payloadOpens).to.equal(opensAfterMetadata + 1);

      await provider.snapshot();
      expect(payloadOpens).to.be.greaterThan(opensAfterMetadata + 1);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('uses the same stable metadata version for stat, read, and snapshot', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-version-'));
    const id = `node-v2-version-${++providerSequence}`;
    const absolutePath = path.join(rootPath, 'note.md');
    await fs.writeFile(absolutePath, 'one');
    const fixedModifiedTime = new Date('2020-01-02T03:04:05.000Z');
    await fs.utimes(absolutePath, fixedModifiedTime, fixedModifiedTime);
    const originalNativeStat = await fs.stat(absolutePath);
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Metadata version', rootPath, roots);
    try {
      await provider.initialize();
      const itemPath = parseWorkspacePath('/note.md');
      const stat = await provider.stat(itemPath);
      const read = await provider.readFile(itemPath);
      const snapshotEntry = (await provider.snapshot()).entries.find(
        (entry) => entry.path === itemPath,
      );
      expect(read?.entry.version).to.equal(stat?.version);
      expect(snapshotEntry?.version).to.equal(stat?.version);

      await fs.writeFile(absolutePath, 'two');
      await fs.utimes(absolutePath, originalNativeStat.atime, originalNativeStat.mtime);
      const changed = await provider.stat(itemPath);
      expect(changed?.lastModified).to.equal(stat?.lastModified);
      expect(changed?.version).not.to.equal(stat?.version);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('retries a descriptor read when metadata changes before publication', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-read-race-'));
    const id = `node-v2-read-race-${++providerSequence}`;
    const absolutePath = path.join(rootPath, 'note.md');
    await fs.writeFile(absolutePath, 'first');
    roots.register(id, rootPath);
    let attempts = 0;
    const provider = new NodeWorkspaceFileSystemV2(id, 'Read race', rootPath, roots, {
      openReadableFile: async (targetPath) => {
        attempts += 1;
        const attempt = attempts;
        const handle = await fs.open(targetPath, 'r+');
        let statCalls = 0;
        return {
          stat: async () => {
            statCalls += 1;
            if (attempt === 1 && statCalls === 2) {
              const replacement = Buffer.from('second');
              await handle.truncate(0);
              await handle.write(replacement, 0, replacement.byteLength, 0);
              await handle.sync();
            }
            return handle.stat({ bigint: true });
          },
          readFile: () => handle.readFile(),
          close: () => handle.close(),
        };
      },
    });
    try {
      await provider.initialize();
      const itemPath = parseWorkspacePath('/note.md');
      const read = await provider.readFile(itemPath);
      expect(new TextDecoder().decode(read?.data)).to.equal('second');
      expect(attempts).to.equal(2);
      expect(read?.entry.version).to.equal((await provider.stat(itemPath))?.version);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('rehashes only files whose metadata changed between listings', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-digest-'));
    const id = `node-v2-digest-${++providerSequence}`;
    await fs.writeFile(path.join(rootPath, 'stable.md'), 'stable');
    await fs.writeFile(path.join(rootPath, 'edited.md'), 'one');
    roots.register(id, rootPath);
    const hashed: string[] = [];
    const provider = new NodeWorkspaceFileSystemV2(id, 'Digest reuse', rootPath, roots, {
      // Every listing happens well after the writes, so their digests settle.
      now: () => Date.now() + 60_000,
      openReadableFile: async (absolutePath) => {
        const handle = await fs.open(absolutePath, 'r');
        return {
          stat: () => handle.stat({ bigint: true }),
          readFile: () => handle.readFile(),
          hashFile: async () => {
            hashed.push(path.basename(absolutePath));
            const data = await handle.readFile();
            const digest = createHash('sha256').update(data).digest('hex');
            return { digest, byteLength: data.byteLength };
          },
          close: () => handle.close(),
        };
      },
    });
    const versionOf = (listing: readonly { name: string; version: string }[], name: string) =>
      listing.find((entry) => entry.name === name)?.version;
    try {
      await provider.initialize();
      const root = parseWorkspacePath('/');
      const first = await provider.readDirectory(root);
      await provider.readDirectory(root);
      expect([...hashed].sort()).to.deep.equal(['edited.md', 'stable.md']);

      await fs.writeFile(path.join(rootPath, 'edited.md'), 'two');
      // A write this soon can keep the old timestamps (see the next test);
      // give the edit a modified time of its own.
      const edited = new Date('2021-03-04T05:06:07.000Z');
      await fs.utimes(path.join(rootPath, 'edited.md'), edited, edited);
      const second = await provider.readDirectory(root);
      expect([...hashed].sort()).to.deep.equal(['edited.md', 'edited.md', 'stable.md']);
      expect(versionOf(second, 'stable.md')).to.equal(versionOf(first, 'stable.md'));
      expect(versionOf(second, 'edited.md')).not.to.equal(versionOf(first, 'edited.md'));
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('rehashes a file until its times are a second old', async () => {
    // Windows stamps writes from a clock that trails the real one, so a
    // same-size write just after a hash can leave size, mtime and ctime as
    // they were. A digest taken that soon is not one to trust.
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-settle-'));
    const id = `node-v2-settle-${++providerSequence}`;
    await fs.writeFile(path.join(rootPath, 'note.md'), 'one');
    const written = await fs.stat(path.join(rootPath, 'note.md'), { bigint: true });
    const writtenMs = Number(
      (written.ctimeNs > written.mtimeNs ? written.ctimeNs : written.mtimeNs) / 1_000_000n,
    );
    roots.register(id, rootPath);
    let clock = writtenMs + 10;
    let hashes = 0;
    const provider = new NodeWorkspaceFileSystemV2(id, 'Settling', rootPath, roots, {
      now: () => clock,
      openReadableFile: async (absolutePath) => {
        const handle = await fs.open(absolutePath, 'r');
        return {
          stat: () => handle.stat({ bigint: true }),
          readFile: () => handle.readFile(),
          hashFile: async () => {
            hashes += 1;
            const data = await handle.readFile();
            return { digest: createHash('sha256').update(data).digest('hex'), byteLength: 3 };
          },
          close: () => handle.close(),
        };
      },
    });
    try {
      await provider.initialize();
      const note = parseWorkspacePath('/note.md');
      await provider.stat(note);
      await provider.stat(note);
      expect(hashes, 'still settling: hashed each time').to.equal(2);

      clock = writtenMs + 1_500;
      await provider.stat(note);
      await provider.stat(note);
      expect(hashes, 'settled: hashed once more, then remembered').to.equal(3);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });
});

/** What Node reports on Windows when a sync client's Cloud Files filter fails a read. */
function cloudFileReadError(): NodeJS.ErrnoException {
  return Object.assign(new Error('UNKNOWN: unknown error, read'), {
    code: 'UNKNOWN',
    errno: -4094,
    syscall: 'read',
  });
}

describe('NodeWorkspaceFileSystemV2 transient read failures', () => {
  async function withProvider(
    files: Record<string, string>,
    options: ConstructorParameters<typeof NodeWorkspaceFileSystemV2>[4],
    run: (provider: NodeWorkspaceFileSystemV2) => Promise<void>,
  ): Promise<void> {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-transient-'));
    const id = `node-v2-transient-${++providerSequence}`;
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(rootPath, name), content);
    }
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Transient', rootPath, roots, options);
    try {
      await provider.initialize();
      await run(provider);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  }

  /** Real descriptors whose reads fail while `failing(name)` holds. */
  function failingReads(failing: (name: string) => Error | null) {
    return async (absolutePath: string) => {
      const handle = await fs.open(absolutePath, 'r');
      const read = async () => {
        const error = failing(path.basename(absolutePath));
        if (error) throw error;
        return handle.readFile();
      };
      return {
        stat: () => handle.stat({ bigint: true }),
        readFile: read,
        hashFile: async () => {
          const data = await read();
          return {
            digest: createHash('sha256').update(data).digest('hex'),
            byteLength: data.byteLength,
          };
        },
        close: () => handle.close(),
      };
    };
  }

  it('retries a hash that a sync client briefly blocks', async () => {
    let attempts = 0;
    await withProvider(
      { 'note.md': 'synced' },
      {
        openReadableFile: failingReads(() => (++attempts <= 2 ? cloudFileReadError() : null)),
      },
      async (provider) => {
        const [entry] = await provider.readDirectory(parseWorkspacePath('/'));
        expect(attempts).to.equal(3);
        expect(entry).to.not.have.property('readIssue');
        expect(entry?.version).to.equal(
          (await provider.stat(parseWorkspacePath('/note.md')))?.version,
        );
      },
    );
  });

  it('lists a file it cannot read with a read issue instead of failing the folder', async () => {
    await withProvider(
      { 'locked.md': 'held by OneDrive', 'open.md': 'readable' },
      {
        openReadableFile: failingReads((name) =>
          name === 'locked.md' ? cloudFileReadError() : null,
        ),
      },
      async (provider) => {
        const listing = await provider.readDirectory(parseWorkspacePath('/'));
        const locked = listing.find((entry) => entry.name === 'locked.md');
        const open = listing.find((entry) => entry.name === 'open.md');
        expect(open).to.not.have.property('readIssue');
        expect(locked?.kind).to.equal('file');
        const readIssue = locked?.kind === 'file' ? locked.readIssue : undefined;
        expect(readIssue?.code).to.equal('io');
        expect(readIssue?.message).to.include('sync client');
        expect(readIssue?.message).to.include('UNKNOWN: unknown error, read');

        const failure = await provider
          .readFile(parseWorkspacePath('/locked.md'))
          .catch((error: unknown) => error);
        expect(failure).to.be.instanceOf(FsError);
        expect((failure as FsError).path).to.equal(parseWorkspacePath('/locked.md'));
        expect((failure as FsError).retryable).to.equal(true);
      },
    );
  });

  it('bounds the total retry wait one listing spends on unreadable files', async () => {
    const names = ['a.md', 'b.md', 'c.md', 'd.md'];
    let attempts = 0;
    await withProvider(
      Object.fromEntries(names.map((name) => [name, name])),
      {
        openReadableFile: failingReads(() => {
          attempts += 1;
          return cloudFileReadError();
        }),
      },
      async (provider) => {
        const listing = await provider.readDirectory(parseWorkspacePath('/'));
        expect(listing.map((entry) => entry.name)).to.deep.equal(names);
        expect(listing.every((entry) => entry.kind === 'file' && entry.readIssue)).to.equal(true);
        // Four full per-file retry schedules would be 16 reads.
        expect(attempts).to.be.below(names.length * 4);
      },
    );
  });

  it('keeps watching when a changed file cannot be read, then recovers', async () => {
    const control = new ControlledWatcher();
    let locked = true;
    const accessDenied = () =>
      Object.assign(new Error('EACCES: permission denied, read'), { code: 'EACCES' });
    await withProvider(
      { 'note.md': 'synced' },
      {
        acquireWatcher: () => control.handle,
        openReadableFile: failingReads(() => (locked ? accessDenied() : null)),
      },
      async (provider) => {
        const events: FileSystemWatchEvent[] = [];
        const errors: FsError[] = [];
        const subscription = provider.watch((event) => events.push(event), {
          onError: (error) => errors.push(error),
        });
        await subscription.ready;

        await control.emit({ type: 'modified', kind: 'file', path: '/note.md' });
        expect(errors).to.deep.equal([]);
        expect(
          events.some((event) => event.origin === 'external' && event.type === 'modified'),
        ).to.equal(true);
        const [unreadable] = await provider.readDirectory(parseWorkspacePath('/'));
        expect(unreadable?.kind === 'file' && unreadable.readIssue?.code).to.equal(
          'permission-denied',
        );

        locked = false;
        const [readable] = await provider.readDirectory(parseWorkspacePath('/'));
        expect(readable).to.not.have.property('readIssue');
        expect(readable?.version).to.not.equal(unreadable?.version);
        await subscription.dispose();
      },
    );
  });
});

describe('NodeWorkspaceFileSystemV2 watch hardening', () => {
  it('opens a fresh watch session when subscribing during last-unsubscribe teardown', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-race-'));
    const id = `node-v2-watch-race-${++providerSequence}`;
    const firstClose = deferred();
    const secondAcquired = deferred();
    const secondReady = deferred();
    const controls: ControlledWatcher[] = [];
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch race', rootPath, roots, {
      acquireWatcher: () => {
        const index = controls.length;
        const control = new ControlledWatcher(
          index === 0 ? Promise.resolve() : secondReady.promise,
          index === 0 ? () => firstClose.promise : async () => undefined,
        );
        controls.push(control);
        if (index === 1) secondAcquired.resolve();
        return control.handle;
      },
    });

    try {
      await provider.initialize();
      const first = provider.watch(() => undefined);
      await first.ready;
      expect(controls).to.have.length(1);

      const closing = first.dispose();
      const second = provider.watch(() => undefined);
      let secondReadyResolved = false;
      void second.ready.then(() => {
        secondReadyResolved = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(controls).to.have.length(1);
      expect(secondReadyResolved).to.equal(false);

      firstClose.resolve();
      await closing;
      await secondAcquired.promise;
      expect(controls).to.have.length(2);
      expect(secondReadyResolved).to.equal(false);

      secondReady.resolve();
      await second.ready;
      expect(secondReadyResolved).to.equal(true);
      await second.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('does not suppress a genuine external same-path edit after a local write', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-edit-'));
    const id = `node-v2-watch-edit-${++providerSequence}`;
    const control = new ControlledWatcher();
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch edit', rootPath, roots, {
      acquireWatcher: () => control.handle,
    });
    const events: FileSystemWatchEvent[] = [];
    const errors: FsError[] = [];

    try {
      await provider.initialize();
      const subscription = provider.watch((event) => events.push(event), {
        onError: (error) => errors.push(error),
      });
      await subscription.ready;
      expect(control.eventListenerCount).to.equal(1);
      const note = parseWorkspacePath('/note.md');
      await provider.writeFile(note, new TextEncoder().encode('local'));
      const localVersion = (await provider.stat(note))?.version;

      await fs.writeFile(path.join(rootPath, 'note.md'), 'external');
      await control.emit({ type: 'modified', kind: 'file', path: '/note.md' });
      expect(errors).to.deep.equal([]);
      const external = events.findLast((event) => event.origin === 'external');
      expect(external?.type).to.equal('modified');
      expect(external?.version).not.to.equal(localVersion);
      expect(new TextDecoder().decode((await provider.readFile(note))?.data)).to.equal('external');
      await subscription.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('opens no file when a watch session opens, not even a note', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-ignored-'));
    const id = `node-v2-watch-ignored-${++providerSequence}`;
    for (const folder of ['.git/objects', 'node_modules/pkg', 'notes']) {
      await fs.mkdir(path.join(rootPath, folder), { recursive: true });
    }
    await fs.writeFile(path.join(rootPath, '.git', 'objects', 'blob'), 'object');
    await fs.writeFile(path.join(rootPath, 'node_modules', 'pkg', 'index.js'), 'module');
    await fs.writeFile(path.join(rootPath, 'notes', 'note.md'), 'note');
    roots.register(id, rootPath);
    // The provider opens files under the root's real path. On Windows CI,
    // os.tmpdir() is an 8.3 short path (RUNNER~1) that realpath expands.
    const physicalRoot = await fs.realpath(rootPath);
    const opened: string[] = [];
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch ignored', rootPath, roots, {
      acquireWatcher: () => new ControlledWatcher().handle,
      openReadableFile: async (absolutePath) => {
        opened.push(path.relative(physicalRoot, absolutePath).replace(/\\/g, '/'));
        const handle = await fs.open(absolutePath, 'r');
        return {
          stat: () => handle.stat({ bigint: true }),
          readFile: () => handle.readFile(),
          close: () => handle.close(),
        };
      },
    });

    try {
      await provider.initialize();
      const subscription = provider.watch(() => undefined);
      await subscription.ready;
      // Its baseline is metadata: a large workspace is not read on every launch.
      expect(opened).to.deep.equal([]);
      await subscription.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('lists a flat folder holding more notes than the generic wire limit', async function () {
    this.timeout(60_000);
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-flat-'));
    const id = `node-v2-flat-${++providerSequence}`;
    const count = HOST_WIRE_LIMITS.arrayEntries + 1;
    for (let start = 0; start < count; start += 500) {
      await Promise.all(
        Array.from({ length: Math.min(500, count - start) }, (_, n) =>
          fs.writeFile(path.join(rootPath, `note-${String(start + n).padStart(5, '0')}.md`), ''),
        ),
      );
    }
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Flat folder', rootPath, roots);
    try {
      await provider.initialize();
      expect(await provider.readDirectory(parseWorkspacePath(''))).to.have.length(count);
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('watches a workspace larger than the traversal limit', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-large-'));
    const id = `node-v2-watch-large-${++providerSequence}`;
    for (let n = 0; n < 6; n += 1) await fs.writeFile(path.join(rootPath, `${n}.md`), `${n}`);
    roots.register(id, rootPath);
    const control = new ControlledWatcher();
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch large', rootPath, roots, {
      traversalEntryLimit: 2,
      acquireWatcher: () => control.handle,
    });
    const errors: FsError[] = [];
    try {
      await provider.initialize();
      const subscription = provider.watch(() => undefined, {
        onError: (error) => errors.push(error),
      });
      await subscription.ready;
      expect(errors).to.deep.equal([]);
      expect(control.eventListenerCount).to.equal(1);
      await subscription.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('reports a change made while the watcher was starting', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-start-'));
    const id = `node-v2-watch-start-${++providerSequence}`;
    await fs.mkdir(path.join(rootPath, 'notes'));
    await fs.writeFile(path.join(rootPath, 'notes', 'note.md'), 'before');
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch start', rootPath, roots, {
      acquireWatcher: () => {
        // Between the two baselines, as a sync client might.
        fsSync.writeFileSync(path.join(rootPath, 'notes', 'note.md'), 'changed meanwhile');
        return new ControlledWatcher().handle;
      },
    });
    const events: FileSystemWatchEvent[] = [];
    try {
      await provider.initialize();
      const subscription = provider.watch((event) => events.push(event));
      await subscription.ready;
      expect(events.map((event) => event.type)).to.deep.equal(['overflow']);
      await subscription.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it("moves a folder's version on when a note in it is first seen changed", async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-epoch-'));
    const id = `node-v2-watch-epoch-${++providerSequence}`;
    await fs.mkdir(path.join(rootPath, 'notes', 'deep'), { recursive: true });
    await fs.writeFile(path.join(rootPath, 'notes', 'deep', 'note.md'), 'before');
    roots.register(id, rootPath);
    const control = new ControlledWatcher();
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch epoch', rootPath, roots, {
      acquireWatcher: () => control.handle,
    });
    try {
      await provider.initialize();
      const subscription = provider.watch(() => undefined);
      await subscription.ready;
      const notes = parseWorkspacePath('/notes');
      const before = (await provider.stat(notes))?.version;
      await fs.writeFile(path.join(rootPath, 'notes', 'deep', 'note.md'), 'edited elsewhere');
      await control.emit({ type: 'modified', kind: 'file', path: '/notes/deep/note.md' });
      expect((await provider.stat(notes))?.version).not.to.equal(before);
      await subscription.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });

  it('emits overflow when a locally removed path is externally recreated before its echo', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-node-v2-watch-recreate-'));
    const id = `node-v2-watch-recreate-${++providerSequence}`;
    const control = new ControlledWatcher();
    roots.register(id, rootPath);
    const provider = new NodeWorkspaceFileSystemV2(id, 'Watch recreate', rootPath, roots, {
      acquireWatcher: () => control.handle,
    });
    const events: FileSystemWatchEvent[] = [];
    const errors: FsError[] = [];

    try {
      await provider.initialize();
      const subscription = provider.watch((event) => events.push(event), {
        onError: (error) => errors.push(error),
      });
      await subscription.ready;
      expect(control.eventListenerCount).to.equal(1);
      const note = parseWorkspacePath('/note.md');
      await provider.writeFile(note, new TextEncoder().encode('initial'));
      await provider.remove(note);
      events.splice(0);

      await fs.writeFile(path.join(rootPath, 'note.md'), 'recreated');
      await control.emit({ type: 'removed', kind: 'file', path: '/note.md' });
      expect(errors).to.deep.equal([]);
      expect(
        events.some((event) => event.origin === 'external' && event.type === 'overflow'),
      ).to.equal(true);
      expect(new TextDecoder().decode((await provider.readFile(note))?.data)).to.equal('recreated');
      await subscription.dispose();
    } finally {
      await provider.dispose();
      roots.unregister(id);
      await fs.rm(rootPath, { recursive: true, force: true });
    }
  });
});
