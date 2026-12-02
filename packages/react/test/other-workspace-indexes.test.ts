import { expect } from 'chai';
import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import type { WorkspaceIndex, WorkspaceIndexStatus } from '@bendyline/docblocks/workspace-index';
import {
  OtherWorkspaceIndexes,
  type OpenedWorkspaceStorage,
  type OtherWorkspaceIndexesOptions,
} from '../src/WorkspaceIndex/other-workspace-indexes.js';
import { IDLE_WORKSPACE_INDEX_STATUS } from '../src/WorkspaceIndex/useWorkspaceIndex.js';

/** An index whose walk the test finishes by hand. */
class FakeIndex {
  started = false;
  disposed = false;
  paused = false;
  private status: WorkspaceIndexStatus = IDLE_WORKSPACE_INDEX_STATUS;
  private readonly listeners = new Set<() => void>();

  constructor(readonly workspaceId: string) {}

  getStatus = () => this.status;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  start = () => {
    this.started = true;
    this.set({ phase: 'listing' });
  };
  setPaused = (paused: boolean) => {
    this.paused = paused;
  };
  refresh = () => undefined;
  dispose = () => {
    this.disposed = true;
  };

  finishListing(): void {
    this.set({ phase: 'analyzing', listed: true, documentCount: 3 });
  }

  private set(patch: Partial<WorkspaceIndexStatus>): void {
    this.status = { ...this.status, ...patch, generation: this.status.generation + 1 };
    for (const listener of this.listeners) listener();
  }
}

interface Harness {
  readonly controller: OtherWorkspaceIndexes;
  readonly indexes: Map<string, FakeIndex>;
  readonly released: string[];
  readonly opened: string[];
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(
  options: Partial<OtherWorkspaceIndexesOptions> & {
    readonly unavailable?: readonly string[];
    readonly gate?: Promise<void>;
  } = {},
): Harness {
  const indexes = new Map<string, FakeIndex>();
  const released: string[] = [];
  const opened: string[] = [];
  const controller = new OtherWorkspaceIndexes({
    async open(workspaceId): Promise<OpenedWorkspaceStorage | null> {
      opened.push(workspaceId);
      await options.gate;
      if (options.unavailable?.includes(workspaceId)) return null;
      return {
        provider: { id: workspaceId } as unknown as FileSystemProvider,
        release: async () => {
          released.push(workspaceId);
        },
      };
    },
    async createIndex(workspaceId) {
      const index = new FakeIndex(workspaceId);
      indexes.set(workspaceId, index);
      return index as unknown as WorkspaceIndex;
    },
    publishMs: 0,
    ...options,
  });
  return { controller, indexes, released, opened };
}

const WORKSPACES = [
  { id: 'a', name: 'Alpha' },
  { id: 'b', name: 'Beta' },
  { id: 'c', name: 'Gamma' },
  { id: 'd', name: 'Delta' },
];

describe('OtherWorkspaceIndexes', () => {
  it('lists the other workspaces without opening any until enabled', async () => {
    const { controller, opened } = harness();
    controller.setActive('a');
    controller.setWorkspaces(WORKSPACES);
    await tick();
    expect(controller.getSnapshot().map((entry) => [entry.workspaceId, entry.state])).to.deep.equal(
      [
        ['b', 'idle'],
        ['c', 'idle'],
        ['d', 'idle'],
      ],
    );
    expect(opened).to.deep.equal([]);
    controller.reset();
  });

  it('walks two workspaces at a time, starting the next as one finishes listing', async () => {
    const { controller, indexes, opened } = harness();
    controller.setActive('a');
    controller.setWorkspaces(WORKSPACES);
    controller.setEnabled(true);
    await tick();
    expect(opened).to.deep.equal(['b', 'c']);
    expect(indexes.get('b')?.started).to.equal(true);
    expect(controller.getSnapshot().find((entry) => entry.workspaceId === 'd')?.state).to.equal(
      'waiting',
    );

    indexes.get('b')!.finishListing();
    await tick();
    expect(opened).to.deep.equal(['b', 'c', 'd']);
    const b = controller.getSnapshot().find((entry) => entry.workspaceId === 'b')!;
    expect(b.state).to.equal('open');
    expect(b.index).to.equal(indexes.get('b'));
    expect(b.status.listed).to.equal(true);
    controller.reset();
  });

  it('releases a workspace that becomes the open one at once, and opens the one left', async () => {
    const { controller, indexes, released, opened } = harness({ maxConcurrentWalks: 4 });
    controller.setActive('a');
    controller.setWorkspaces(WORKSPACES);
    controller.setEnabled(true);
    await tick();
    const b = indexes.get('b')!;

    controller.setActive('b');
    // Synchronously, so the shell's own index can take the store's lock.
    expect(b.disposed).to.equal(true);
    expect(controller.getSnapshot().map((entry) => entry.workspaceId)).to.deep.equal([
      'a',
      'c',
      'd',
    ]);
    await tick();
    expect(released).to.include('b');
    expect(opened).to.include('a');
    expect(indexes.get('a')?.started).to.equal(true);
    controller.reset();
  });

  it('marks a workspace it cannot open without asking as unavailable', async () => {
    const { controller } = harness({ unavailable: ['c'], maxConcurrentWalks: 4 });
    controller.setActive('a');
    controller.setWorkspaces(WORKSPACES);
    controller.setEnabled(true);
    await tick();
    expect(controller.getSnapshot().find((entry) => entry.workspaceId === 'c')?.state).to.equal(
      'unavailable',
    );
    controller.reset();
  });

  it('keeps open indexes for a while after it is turned off, then releases them', async () => {
    const { controller, indexes, released } = harness({ maxConcurrentWalks: 4, lingerMs: 20 });
    controller.setActive('a');
    controller.setWorkspaces(WORKSPACES);
    controller.setEnabled(true);
    await tick();
    controller.setEnabled(false);
    expect(indexes.get('b')?.disposed).to.equal(false);
    // Back on before the linger runs out: nothing was released.
    controller.setEnabled(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(indexes.get('b')?.disposed).to.equal(false);

    controller.setEnabled(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(indexes.get('b')?.disposed).to.equal(true);
    expect(released).to.have.members(['b', 'c', 'd']);
    expect(controller.getSnapshot().every((entry) => entry.state === 'idle')).to.equal(true);
    controller.reset();
  });

  it('releases what finishes opening after it was reset', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { controller, indexes, released } = harness({ gate });
    controller.setActive('a');
    controller.setWorkspaces(WORKSPACES);
    controller.setEnabled(true);
    await tick();
    controller.reset();
    open();
    await tick();
    await tick();
    expect(indexes.size).to.equal(0);
    expect(released).to.have.members(['b', 'c']);
    expect(controller.getSnapshot()).to.deep.equal([]);
  });
});
