import { expect } from 'chai';
import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import { FsError } from '@bendyline/docblocks/filesystem';
import type { WorkspaceDescriptor } from '@bendyline/docblocks/workspace';
import {
  openFolder,
  openFolderFailureText,
  pickBrowserFolder,
  pickHostFolder,
  type OpenFolderSteps,
} from '../src/DocBlocksShell/open-folder.js';

const descriptor: WorkspaceDescriptor = {
  id: 'ws-1',
  name: 'Notes',
  type: 'host-native',
  rootPath: '/Users/me/Notes',
  lastOpened: new Date(0).toISOString(),
};

function provider(id: string): FileSystemProvider {
  return { id, label: id } as unknown as FileSystemProvider;
}

function steps(overrides: Partial<OpenFolderSteps> = {}) {
  const log: string[] = [];
  const all: OpenFolderSteps = {
    pick: async () => {
      log.push('pick');
      return { descriptor };
    },
    saveDescriptor: async () => {
      log.push('save');
    },
    createProvider: async () => {
      log.push('create');
      return provider('made');
    },
    isCurrent: () => true,
    leaveCurrentDocument: async () => {
      log.push('leave');
      return true;
    },
    release: async (released) => {
      log.push(`release:${released.id}`);
    },
    ...overrides,
  };
  return { steps: all, log };
}

describe('openFolder', () => {
  it('opens in order and hands the provider over without releasing it', async () => {
    const { steps: s, log } = steps();
    const outcome = await openFolder(s);
    expect(outcome.kind).to.equal('opened');
    if (outcome.kind === 'opened') {
      expect(outcome.descriptor).to.equal(descriptor);
      expect(outcome.provider.id).to.equal('made');
    }
    expect(log).to.deep.equal(['pick', 'save', 'create', 'leave']);
  });

  it('uses the provider the picker made instead of making another', async () => {
    const { steps: s, log } = steps({
      pick: async () => ({ descriptor, provider: provider('picked') }),
    });
    const outcome = await openFolder(s);
    expect(outcome.kind === 'opened' && outcome.provider.id).to.equal('picked');
    expect(log).to.deep.equal(['save', 'leave']);
  });

  it('reads a closed picker as a cancel, both ways a picker says so', async () => {
    expect((await openFolder(steps({ pick: async () => null }).steps)).kind).to.equal('cancelled');
    const abort = new DOMException('The user aborted a request.', 'AbortError');
    const { steps: s, log } = steps({
      pick: async () => {
        throw abort;
      },
    });
    expect((await openFolder(s)).kind).to.equal('cancelled');
    expect(log).to.deep.equal([]);
  });

  it('reports a failure to save the folder instead of hiding it, and releases what it made', async () => {
    const failure = new Error('IndexedDB unavailable');
    const { steps: s, log } = steps({
      pick: async () => ({ descriptor, provider: provider('picked') }),
      saveDescriptor: async () => {
        throw failure;
      },
    });
    const outcome = await openFolder(s);
    expect(outcome).to.deep.equal({ kind: 'failed', stage: 'save', error: failure });
    expect(log).to.deep.equal(['release:picked']);
  });

  it('reports a provider that cannot be made', async () => {
    const failure = new FsError('permission-denied', 'Access denied.');
    const outcome = await openFolder(
      steps({
        createProvider: async () => {
          throw failure;
        },
      }).steps,
    );
    expect(outcome).to.deep.equal({ kind: 'failed', stage: 'open', error: failure });
  });

  it('releases the provider when a newer navigation takes over at any step', async () => {
    for (const stopAfter of ['pick', 'save', 'create'] as const) {
      let current = true;
      const { steps: s, log } = steps({
        pick: async () => {
          if (stopAfter === 'pick') current = false;
          return { descriptor, provider: provider('picked') };
        },
        saveDescriptor: async () => {
          if (stopAfter === 'save') current = false;
        },
        isCurrent: () => current,
      });
      if (stopAfter === 'create') {
        s.pick = async () => ({ descriptor });
        s.createProvider = async () => {
          current = false;
          return provider('made');
        };
      }
      const outcome = await openFolder(s);
      expect(outcome.kind, stopAfter).to.equal('superseded');
      expect(
        log.filter((entry) => entry.startsWith('release:')),
        stopAfter,
      ).to.have.length(1);
    }
  });

  it('stays on the open document when it cannot be left, releasing the new provider', async () => {
    const { steps: s, log } = steps({ leaveCurrentDocument: async () => false });
    expect((await openFolder(s)).kind).to.equal('stayed');
    expect(log.at(-1)).to.equal('release:made');
  });

  it('keeps a failing release from replacing the outcome', async () => {
    const outcome = await openFolder(
      steps({
        leaveCurrentDocument: async () => false,
        release: async () => {
          throw new Error('dispose failed');
        },
      }).steps,
    );
    expect(outcome.kind).to.equal('stayed');
  });

  it('explains failures in plain words', () => {
    expect(openFolderFailureText('pick', new DOMException('x', 'NotAllowedError'))).to.contain(
      "wasn't allowed",
    );
    expect(openFolderFailureText('open', new FsError('permission-denied', 'x'))).to.contain(
      "wasn't allowed",
    );
    expect(openFolderFailureText('save', new Error('x'))).to.contain('added to your workspaces');
    expect(openFolderFailureText('open', new Error('ETIMEDOUT'))).not.to.contain('ETIMEDOUT');
  });

  it('turns each picker into a picked folder', async () => {
    expect(await pickHostFolder(async () => null)()).to.equal(null);
    const host = await pickHostFolder(async () => ({ id: 'ws', name: 'Notes', rootPath: '/n' }))();
    expect(host?.descriptor).to.include({
      id: 'ws',
      name: 'Notes',
      type: 'host-native',
      rootPath: '/n',
    });
    expect(host?.provider).to.equal(undefined);
    const browser = await pickBrowserFolder(async () => provider('native-notes'))();
    expect(browser?.descriptor).to.include({
      id: 'native-notes',
      name: 'native-notes',
      type: 'native',
    });
    expect(browser?.provider?.id).to.equal('native-notes');
  });
});
