import { expect } from 'chai';
import {
  NativeFileSystemProvider,
  chooseNativeFolderAgain,
  nativeFolderAccessLapsed,
  requestNativeFolderAccess,
  restoreNativeFolder,
  tryRestoreNativeFolder,
} from '../src/filesystem/native-provider.js';
import { NativeFileSystemEmulator, nativeDomError } from './helpers/native-file-system-emulator.js';
import { defineFileSystemProviderV1Conformance } from './helpers/filesystem-v1-conformance.js';

function domError(name: string, message = name): DOMException {
  return new DOMException(message, name);
}

async function captureRejection(operation: () => Promise<unknown>): Promise<unknown> {
  try {
    await operation();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected operation to reject');
}

function mockFile(name: string, bytes = new Uint8Array([1, 2, 3])): File {
  return {
    name,
    size: bytes.byteLength,
    lastModified: 1,
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
    text: async () => new TextDecoder().decode(bytes),
  } as unknown as File;
}

describe('NativeFileSystemProvider', () => {
  it('writes only the visible bytes for sliced Uint8Array binary data', async () => {
    const writes: unknown[] = [];
    const writable = {
      write: async (chunk: unknown) => {
        writes.push(chunk);
      },
      close: async () => undefined,
    } as unknown as FileSystemWritableFileStream;
    const fileHandle = {
      createWritable: async () => writable,
    } as unknown as FileSystemFileHandle;
    const root = {
      name: 'root',
      kind: 'directory',
      getDirectoryHandle: async () => root as unknown as FileSystemDirectoryHandle,
      getFileHandle: async () => fileHandle,
    } as unknown as FileSystemDirectoryHandle;

    const provider = new NativeFileSystemProvider('native-test', root);
    const backing = new Uint8Array([1, 2, 3, 4]).buffer;

    await provider.writeBinary('/file.bin', new Uint8Array(backing, 1, 2));

    expect(writes).to.have.length(1);
    expect(writes[0]).to.be.instanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(writes[0] as ArrayBuffer))).to.deep.equal([2, 3]);
  });

  it('propagates permission failures instead of reporting a missing file', async () => {
    const root = {
      name: 'root',
      kind: 'directory',
      getFileHandle: async () => {
        throw domError('NotAllowedError', 'permission revoked');
      },
    } as unknown as FileSystemDirectoryHandle;

    const provider = new NativeFileSystemProvider('native-permission', root);
    const error = await captureRejection(() => provider.readFile('/secret.md'));

    expect(error).to.be.instanceOf(DOMException);
    expect((error as DOMException).name).to.equal('NotAllowedError');
  });

  it('returns null only for an expected missing-file failure', async () => {
    const root = {
      name: 'root',
      kind: 'directory',
      getFileHandle: async () => {
        throw domError('NotFoundError');
      },
    } as unknown as FileSystemDirectoryHandle;

    const provider = new NativeFileSystemProvider('native-missing', root);
    expect(await provider.readFile('/missing.md')).to.equal(null);
  });

  it('rejects a file move when the destination write fails', async () => {
    const sourceHandle = {
      kind: 'file',
      name: 'source.md',
      getFile: async () => mockFile('source.md'),
    } as unknown as FileSystemFileHandle;
    const destinationHandle = {
      kind: 'file',
      name: 'destination.md',
      createWritable: async () =>
        ({
          write: async () => {
            throw domError('QuotaExceededError', 'disk full');
          },
          close: async () => undefined,
          abort: async () => undefined,
        }) as unknown as FileSystemWritableFileStream,
    } as unknown as FileSystemFileHandle;
    const removed: string[] = [];
    const root = {
      name: 'root',
      kind: 'directory',
      getFileHandle: async (name: string, options?: { create?: boolean }) => {
        if (name === 'source.md') return sourceHandle;
        if (name === 'destination.md' && options?.create) return destinationHandle;
        throw domError('NotFoundError');
      },
      getDirectoryHandle: async () => {
        throw domError('NotFoundError');
      },
      removeEntry: async (name: string) => {
        removed.push(name);
      },
    } as unknown as FileSystemDirectoryHandle;

    const provider = new NativeFileSystemProvider('native-write-failure', root);
    const error = await captureRejection(() => provider.rename('/source.md', '/destination.md'));

    expect((error as DOMException).name).to.equal('QuotaExceededError');
    expect(removed).to.deep.equal([]);
  });

  it('rolls back the destination and rejects when source deletion fails', async () => {
    const sourceHandle = {
      kind: 'file',
      name: 'source.md',
      getFile: async () => mockFile('source.md'),
    } as unknown as FileSystemFileHandle;
    const destinationHandle = {
      kind: 'file',
      name: 'destination.md',
      createWritable: async () =>
        ({
          write: async () => undefined,
          close: async () => undefined,
          abort: async () => undefined,
        }) as unknown as FileSystemWritableFileStream,
    } as unknown as FileSystemFileHandle;
    const removed: string[] = [];
    const root = {
      name: 'root',
      kind: 'directory',
      getFileHandle: async (name: string, options?: { create?: boolean }) => {
        if (name === 'source.md') return sourceHandle;
        if (name === 'destination.md' && options?.create) return destinationHandle;
        throw domError('NotFoundError');
      },
      getDirectoryHandle: async () => {
        throw domError('NotFoundError');
      },
      removeEntry: async (name: string) => {
        removed.push(name);
        if (name === 'source.md') throw domError('NotAllowedError', 'source is locked');
      },
    } as unknown as FileSystemDirectoryHandle;

    const provider = new NativeFileSystemProvider('native-delete-failure', root);
    const error = await captureRejection(() => provider.rename('/source.md', '/destination.md'));

    expect((error as DOMException).name).to.equal('NotAllowedError');
    expect(removed).to.deep.equal(['source.md', 'destination.md']);
  });

  it('restores a directory gutted by a partial delete and removes the copy', async () => {
    const fileSystem = new NativeFileSystemEmulator();
    fileSystem.seedFile('/source/a.md', 'alpha');
    fileSystem.seedFile('/source/b.md', 'bravo');
    // Removing a directory is not atomic: the delete takes 'a.md' and then
    // fails, leaving the source present but missing a child.
    fileSystem.failRemoveAfterDeleting(
      '/source',
      ['a.md'],
      nativeDomError('NotAllowedError', 'entry locked'),
    );

    const provider = new NativeFileSystemProvider('native-partial-delete', fileSystem.rootHandle);
    const error = await captureRejection(() => provider.rename('/source', '/destination'));

    expect((error as DOMException).name).to.equal('NotAllowedError');
    expect(fileSystem.readBytes('/source/a.md')).to.deep.equal([...encoded('alpha')]);
    expect(fileSystem.readBytes('/source/b.md')).to.deep.equal([...encoded('bravo')]);
    expect(fileSystem.exists('/destination')).to.equal(false);
  });

  it('keeps the copy when a directory gutted by a partial delete cannot be restored', async () => {
    const fileSystem = new NativeFileSystemEmulator();
    fileSystem.seedFile('/source/a.md', 'alpha');
    fileSystem.seedFile('/source/b.md', 'bravo');
    fileSystem.failRemoveAfterDeleting(
      '/source',
      ['a.md'],
      nativeDomError('NotAllowedError', 'entry locked'),
    );
    // Rebuilding the source from the copy fails too, so it cannot be made whole.
    fileSystem.failNext('write', '/source/a.md', nativeDomError('NotAllowedError', 'read-only'));

    const provider = new NativeFileSystemProvider('native-partial-keep', fileSystem.rootHandle);
    const error = await captureRejection(() => provider.rename('/source', '/destination'));

    // The copy is the only complete one left; rollback must not delete it.
    expect((error as Error).name).to.equal('NativeMoveRecoveryError');
    expect(fileSystem.readBytes('/destination/a.md')).to.deep.equal([...encoded('alpha')]);
    expect(fileSystem.readBytes('/destination/b.md')).to.deep.equal([...encoded('bravo')]);
  });
});

/** Set whether the page has transient user activation. Returns a restore. */
function stubUserActivation(isActive: boolean): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userActivation: { isActive } },
  });
  return () => {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete (globalThis as { navigator?: unknown }).navigator;
  };
}

/** The browser's store of folder handles, holding one handle. Returns a restore. */
function stubHandleStore(handle: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const request = <T>(result: T) => {
    const pending: { result: T; onsuccess?: () => void } = { result };
    queueMicrotask(() => pending.onsuccess?.());
    return pending;
  };
  const db = {
    transaction: () => ({ objectStore: () => ({ get: () => request(handle) }) }),
    close: () => undefined,
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: { open: () => request(db) },
  });
  return () => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  };
}

describe('restoreNativeFolder', () => {
  it('without a prompt, opens a folder only while the browser still allows reading it', async () => {
    const asked: string[] = [];
    let state = 'granted';
    const handle = Object.assign(new NativeFileSystemEmulator().rootHandle, {
      queryPermission: async ({ mode }: { mode: string }) => {
        asked.push(`query ${mode}`);
        return state;
      },
      requestPermission: async () => {
        asked.push('request');
        return 'granted';
      },
    });
    const restore = stubHandleStore(handle);
    try {
      expect(await restoreNativeFolder('w1', { prompt: false })).to.be.instanceOf(
        NativeFileSystemProvider,
      );
      state = 'prompt';
      expect(await restoreNativeFolder('w1', { prompt: false })).to.equal(null);
      expect(asked).to.deep.equal(['query read', 'query read']);

      // From a click it asks.
      expect(await restoreNativeFolder('w1')).to.be.instanceOf(NativeFileSystemProvider);
      expect(asked.slice(2)).to.deep.equal(['query readwrite', 'request']);
    } finally {
      restore();
    }
  });

  it('without a prompt, checks the access mode the caller needs', async () => {
    const asked: string[] = [];
    const handle = Object.assign(new NativeFileSystemEmulator().rootHandle, {
      queryPermission: async ({ mode }: { mode: string }) => {
        asked.push(mode);
        return mode === 'read' ? 'granted' : 'prompt';
      },
      requestPermission: async () => 'granted',
    });
    const restore = stubHandleStore(handle);
    try {
      expect(await restoreNativeFolder('w1', { prompt: false, mode: 'readwrite' })).to.equal(null);
      expect(asked).to.deep.equal(['readwrite']);
    } finally {
      restore();
    }
  });

  it('asks for a folder only right after the person acted', async () => {
    let requested = 0;
    const handle = Object.assign(new NativeFileSystemEmulator().rootHandle, {
      queryPermission: async () => 'prompt',
      requestPermission: async () => {
        requested += 1;
        return 'granted';
      },
    });
    const restoreStore = stubHandleStore(handle);
    let restoreNavigator = stubUserActivation(false);
    try {
      expect(await restoreNativeFolder('w1')).to.equal(null);
      expect(await requestNativeFolderAccess('w1')).to.equal(false);
      expect(requested).to.equal(0);
      restoreNavigator();
      restoreNavigator = stubUserActivation(true);
      expect(await requestNativeFolderAccess('w1')).to.equal(true);
      expect(requested).to.equal(1);
    } finally {
      restoreNavigator();
      restoreStore();
    }
  });

  it('says why a folder did not open', async () => {
    let state = 'prompt';
    let answer = 'denied';
    const handle = Object.assign(new NativeFileSystemEmulator().rootHandle, {
      queryPermission: async () => state,
      requestPermission: async () => {
        state = answer;
        return answer;
      },
    });
    const restoreStore = stubHandleStore(handle);
    const restoreNavigator = stubUserActivation(true);
    try {
      // Silently: a lapsed grant, then a blocked one.
      expect(await tryRestoreNativeFolder('w1', { prompt: false })).to.deep.equal({
        kind: 'needs-permission',
      });
      state = 'denied';
      expect(await tryRestoreNativeFolder('w1', { prompt: false })).to.deep.equal({
        kind: 'blocked',
      });
      // From a click: declining leaves it askable; blocking does not.
      state = 'prompt';
      answer = 'prompt';
      expect(await tryRestoreNativeFolder('w1')).to.deep.equal({ kind: 'needs-permission' });
      answer = 'denied';
      expect(await tryRestoreNativeFolder('w1')).to.deep.equal({ kind: 'blocked' });
      state = 'granted';
      const ready = await tryRestoreNativeFolder('w1');
      expect(ready.kind).to.equal('ready');
    } finally {
      restoreNavigator();
      restoreStore();
    }
  });

  it('reports a folder whose handle is gone as missing', async () => {
    const restore = stubHandleStore(null);
    try {
      expect(await tryRestoreNativeFolder('w1', { prompt: false })).to.deep.equal({
        kind: 'missing',
      });
      expect(await restoreNativeFolder('w1')).to.equal(null);
    } finally {
      restore();
    }
  });

  it('points a workspace at a newly chosen folder under the same id', async () => {
    const picked = Object.assign(new NativeFileSystemEmulator().rootHandle, { name: 'moved' });
    const stored: Array<[unknown, unknown]> = [];
    const previousPicker = Object.getOwnPropertyDescriptor(globalThis, 'showDirectoryPicker');
    const previousDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'showDirectoryPicker', {
      configurable: true,
      value: async () => picked,
    });
    const db = {
      transaction: () => {
        const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
          objectStore: () => ({
            put: (value: unknown, key: unknown) => {
              stored.push([key, value]);
              queueMicrotask(() => tx.oncomplete?.());
            },
          }),
        };
        return tx;
      },
      close: () => undefined,
    };
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open: () => {
          const pending: { result: unknown; onsuccess?: () => void } = { result: db };
          queueMicrotask(() => pending.onsuccess?.());
          return pending;
        },
      },
    });
    try {
      expect(await chooseNativeFolderAgain('native-notes-1')).to.equal('moved');
      expect(stored).to.deep.equal([['native-notes-1', picked]]);
    } finally {
      if (previousPicker) Object.defineProperty(globalThis, 'showDirectoryPicker', previousPicker);
      else delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
      if (previousDb) Object.defineProperty(globalThis, 'indexedDB', previousDb);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });

  it('reports a lapsed folder grant without asking', async () => {
    let state = 'prompt';
    let requested = 0;
    const handle = Object.assign(new NativeFileSystemEmulator().rootHandle, {
      queryPermission: async () => state,
      requestPermission: async () => {
        requested += 1;
        return 'granted';
      },
    });
    const restore = stubHandleStore(handle);
    try {
      expect(await nativeFolderAccessLapsed('w1')).to.equal(true);
      state = 'granted';
      expect(await nativeFolderAccessLapsed('w1')).to.equal(false);
      expect(requested).to.equal(0);
    } finally {
      restore();
    }
  });

  it('treats a permission check that never answers as not granted', async () => {
    let requested = 0;
    const handle = Object.assign(new NativeFileSystemEmulator().rootHandle, {
      queryPermission: () => new Promise<string>(() => undefined),
      requestPermission: async () => {
        requested += 1;
        return 'granted';
      },
    });
    const restore = stubHandleStore(handle);
    try {
      // Silent restores give up rather than stall the caller...
      expect(await restoreNativeFolder('w1', { prompt: false, queryTimeoutMs: 5 })).to.equal(null);
      expect(requested).to.equal(0);
      // ...and a click falls through to the request, which a grant answers.
      expect(await restoreNativeFolder('w1', { queryTimeoutMs: 5 })).to.be.instanceOf(
        NativeFileSystemProvider,
      );
      expect(requested).to.equal(1);
    } finally {
      restore();
    }
  });
});

function encoded(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

defineFileSystemProviderV1Conformance(
  'NativeFileSystemProvider',
  () =>
    new NativeFileSystemProvider('native-conformance', new NativeFileSystemEmulator().rootHandle),
);
