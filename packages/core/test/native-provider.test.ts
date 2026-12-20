import { expect } from 'chai';
import {
  NativeFileSystemProvider,
  chooseNativeFolderAgain,
  nativeFolderAccessLapsed,
  requestNativeFolderAccess,
  restoreNativeFolder,
  tryRestoreNativeFolder,
} from '../src/filesystem/native-provider.js';
import { NativeFileSystemEmulator } from './helpers/native-file-system-emulator.js';
import { defineFileSystemProviderV1Conformance } from './helpers/filesystem-v1-conformance.js';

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

defineFileSystemProviderV1Conformance(
  'NativeFileSystemProvider',
  () =>
    new NativeFileSystemProvider('native-conformance', new NativeFileSystemEmulator().rootHandle),
);
