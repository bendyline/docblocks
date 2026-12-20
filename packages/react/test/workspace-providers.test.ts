import { expect } from 'chai';
import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import type { WorkspaceDescriptor } from '@bendyline/docblocks/workspace';
import {
  openWorkspaceProvider,
  switchWorkspace,
  type WorkspaceProviderSources,
} from '../src/DocBlocksShell/workspace-providers.js';

function provider(id: string): FileSystemProvider {
  return { id, label: id } as unknown as FileSystemProvider;
}

function workspace(type: WorkspaceDescriptor['type'], extra: Partial<WorkspaceDescriptor> = {}) {
  return { id: `ws-${type}`, name: `Notes ${type}`, type, ...extra } as WorkspaceDescriptor;
}

function sources(overrides: Partial<WorkspaceProviderSources> = {}) {
  const calls: string[] = [];
  const all: WorkspaceProviderSources = {
    transient: () => null,
    registerHostWorkspace: async (id) => {
      calls.push(`register:${id}`);
    },
    createHostProvider: async (ws, rootPath) => {
      calls.push(`host:${rootPath}`);
      return provider(`host-${ws.id}`);
    },
    restoreBrowserFolder: async (id, silent) => {
      calls.push(`restore:${id}:${silent ? 'silent' : 'prompt'}`);
      return { kind: 'ready', provider: provider(`native-${id}`) } as never;
    },
    createIndexedDbProvider: async (ws) => {
      calls.push(`idb:${ws.id}`);
      return provider(`idb-${ws.id}`);
    },
    ...overrides,
  };
  return { sources: all, calls };
}

describe('openWorkspaceProvider', () => {
  it('hands back a transient workspace’s own provider without owning it', async () => {
    const transient = provider('loose');
    const { sources: s, calls } = sources({ transient: () => transient });
    const outcome = await openWorkspaceProvider(workspace('host-native', { rootPath: '/x' }), s);
    expect(outcome).to.deep.equal({ kind: 'ready', provider: transient, owned: false });
    expect(calls).to.deep.equal([]);
  });

  it('registers a host folder before opening it, and reports a refusal instead of hiding it', async () => {
    const ws = workspace('host-native', { rootPath: '/Users/me/Notes' });
    const ok = sources();
    const opened = await openWorkspaceProvider(ws, ok.sources);
    expect(opened.kind === 'ready' && opened.owned).to.equal(true);
    expect(ok.calls).to.deep.equal(['register:ws-host-native', 'host:/Users/me/Notes']);

    const refusal = new Error('Workspace capability is not registered');
    const refused = sources({
      registerHostWorkspace: async () => {
        throw refusal;
      },
    });
    expect(await openWorkspaceProvider(ws, refused.sources)).to.deep.equal({
      kind: 'unavailable',
      error: refusal,
    });
    expect(refused.calls).to.deep.equal([]);
    const rootless = await openWorkspaceProvider(workspace('host-native'), ok.sources);
    expect(rootless.kind).to.equal('unavailable');
  });

  it('restores a browser folder silently only when asked to, and says why one did not open', async () => {
    const ws = workspace('native');
    const { sources: s, calls } = sources();
    await openWorkspaceProvider(ws, s, { silent: true });
    await openWorkspaceProvider(ws, s);
    expect(calls).to.deep.equal(['restore:ws-native:silent', 'restore:ws-native:prompt']);

    const lapsed = sources({
      restoreBrowserFolder: async () => ({ kind: 'needs-permission' }),
    });
    expect(await openWorkspaceProvider(ws, lapsed.sources)).to.deep.equal({
      kind: 'folder-access',
      reason: 'needs-permission',
    });
  });

  it('opens browser storage for everything else', async () => {
    const { sources: s, calls } = sources();
    const outcome = await openWorkspaceProvider(workspace('indexeddb'), s);
    expect(outcome.kind === 'ready' && outcome.provider.id).to.equal('idb-ws-indexeddb');
    expect(calls).to.deep.equal(['idb:ws-indexeddb']);
  });
});

describe('switchWorkspace', () => {
  function steps(overrides: Partial<Parameters<typeof switchWorkspace>[0]> = {}) {
    const released: string[] = [];
    return {
      released,
      steps: {
        open: async () => ({ kind: 'ready' as const, provider: provider('next'), owned: true }),
        isCurrent: () => true,
        leaveCurrentDocument: async () => true,
        release: async (p: FileSystemProvider) => {
          released.push(p.id);
        },
        ...overrides,
      },
    };
  }

  it('switches, handing the provider over without releasing it', async () => {
    const run = steps();
    const outcome = await switchWorkspace(run.steps);
    expect(outcome.kind === 'switched' && outcome.provider.id).to.equal('next');
    expect(run.released).to.deep.equal([]);
  });

  it('releases what it opened when overtaken or when the document cannot be left', async () => {
    const overtaken = steps({ isCurrent: () => false });
    expect((await switchWorkspace(overtaken.steps)).kind).to.equal('superseded');
    expect(overtaken.released).to.deep.equal(['next']);

    const stayed = steps({ leaveCurrentDocument: async () => false });
    expect((await switchWorkspace(stayed.steps)).kind).to.equal('stayed');
    expect(stayed.released).to.deep.equal(['next']);
  });

  it('never releases a transient workspace’s provider, which its registry owns', async () => {
    const run = steps({
      open: async () => ({ kind: 'ready' as const, provider: provider('loose'), owned: false }),
      isCurrent: () => false,
    });
    expect((await switchWorkspace(run.steps)).kind).to.equal('superseded');
    expect(run.released).to.deep.equal([]);
  });

  it('passes on why a workspace did not open', async () => {
    const run = steps({
      open: async () => ({ kind: 'folder-access' as const, reason: 'missing' as const }),
    });
    expect(await switchWorkspace(run.steps)).to.deep.equal({
      kind: 'folder-access',
      reason: 'missing',
    });
    const failure = new Error('IndexedDB blocked');
    const broken = steps({
      open: async () => {
        throw failure;
      },
    });
    expect(await switchWorkspace(broken.steps)).to.deep.equal({
      kind: 'unavailable',
      error: failure,
    });
  });
});
