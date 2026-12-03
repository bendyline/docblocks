import { expect } from 'chai';
import * as React from 'react';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  IndexedDBFileSystemStore,
  IndexedDBFileSystemTransaction,
  IndexedDBFileSystemTransactionMode,
} from '@bendyline/docblocks/filesystem';
import {
  getWorkspace,
  saveWorkspace,
  setWorkspaceRegistryStore,
  type WorkspaceDescriptor,
} from '@bendyline/docblocks/workspace';
import { WorkspacePicker } from '../src/WorkspacePicker/WorkspacePicker.js';
import { act } from './helpers/renderHook.js';

(globalThis as typeof globalThis & { React: typeof React }).React = React;

/** The registry's IndexedDB store, in memory. */
class MemoryRegistryStore implements IndexedDBFileSystemStore {
  private entries = new Map<string, unknown>();

  public async transaction<T>(
    mode: IndexedDBFileSystemTransactionMode,
    operation: (transaction: IndexedDBFileSystemTransaction) => Promise<T>,
  ): Promise<T> {
    const staged = new Map(this.entries);
    const result = await operation({
      get: async <V>(key: string) => (structuredClone(staged.get(key)) as V) ?? null,
      put: async <V>(key: string, value: V) => {
        staged.set(key, structuredClone(value));
      },
      delete: async (key: string) => {
        staged.delete(key);
      },
      keys: async () => [...staged.keys()],
      hasKeyWithPrefix: async (prefix: string) =>
        [...staged.keys()].some((key) => key.startsWith(prefix)),
    });
    if (mode === 'readwrite') this.entries = staged;
    return result;
  }
}

const OLD = '2020-01-01T00:00:00.000Z';
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function pick(
  container: HTMLElement,
  name: string,
  onSelect: (ws: WorkspaceDescriptor) => boolean | Promise<boolean> | void,
) {
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(WorkspacePicker, {
        activeWorkspaceId: 'home',
        onSelect,
        onOpenFolder: () => undefined,
      }),
    );
    await settle();
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('.db-workspace-picker-btn')?.click();
    await settle();
  });
  const item = [
    ...container.querySelectorAll<HTMLButtonElement>('.db-workspace-dropdown-item'),
  ].find((button) => button.textContent?.includes(name));
  if (!item) throw new Error(`no picker item for ${name}`);
  await act(async () => {
    item.click();
    await settle();
  });
  await act(async () => root.unmount());
}

describe('WorkspacePicker recency', () => {
  let container: HTMLElement;

  beforeEach(async () => {
    setWorkspaceRegistryStore(new MemoryRegistryStore());
    for (const [id, name] of [
      ['home', 'Home base'],
      ['folder', 'Notes folder'],
    ] as const) {
      await saveWorkspace({ id, name, type: 'indexeddb', lastOpened: OLD });
    }
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    setWorkspaceRegistryStore(null);
  });

  it('leaves a workspace that did not open out of the recent order', async () => {
    const chosen: string[] = [];
    await pick(container, 'Notes folder', async (ws) => {
      chosen.push(ws.id);
      return false;
    });
    expect(chosen).to.deep.equal(['folder']);
    expect((await getWorkspace('folder'))?.lastOpened).to.equal(OLD);
  });

  it('marks a workspace recently used once it opened', async () => {
    await pick(container, 'Notes folder', async () => true);
    expect((await getWorkspace('folder'))?.lastOpened).to.not.equal(OLD);
  });

  it('still marks it for hosts that report nothing', async () => {
    await pick(container, 'Notes folder', () => undefined);
    expect((await getWorkspace('folder'))?.lastOpened).to.not.equal(OLD);
  });
});
