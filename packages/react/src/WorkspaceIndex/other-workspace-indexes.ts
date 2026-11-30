/**
 * The indexes of the device's other workspaces, opened for searching all of
 * them at once. The open workspace's own index stays the shell's
 * (`useWorkspaceIndex`); this keeps one for every other workspace while
 * cross-workspace search is in use, and none otherwise.
 *
 * - **A few at a time.** Each index walks its workspace on the page, so at
 *   most `maxConcurrentWalks` list at once; the next starts as one finishes
 *   listing (analysis continues in its worker).
 * - **Never two on one store.** A workspace's stored index is held by one
 *   worker at a time (a Web Lock). The workspace that becomes the open one
 *   has its index here released at once, so the shell's index can take it.
 * - **Lingers.** Turned off, opened indexes are kept for `lingerMs` before
 *   they are released, so going back to search does not walk everything again.
 */

import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import type { WorkspaceIndex, WorkspaceIndexStatus } from '@bendyline/docblocks/workspace-index';
import { IDLE_WORKSPACE_INDEX_STATUS } from './useWorkspaceIndex.js';

export interface OtherWorkspace {
  readonly id: string;
  readonly name: string;
}

/**
 * `idle`: not wanted yet. `waiting`: wanted, for a walk to finish elsewhere.
 * `opening`: its storage and index are being opened. `open`: searchable (it
 * may still be listing). `unavailable`: its storage cannot be opened without
 * asking (a browser-granted folder) or failed to open.
 */
export type OtherWorkspaceIndexState = 'idle' | 'waiting' | 'opening' | 'open' | 'unavailable';

export interface OtherWorkspaceIndex {
  readonly workspaceId: string;
  readonly name: string;
  readonly state: OtherWorkspaceIndexState;
  readonly index: WorkspaceIndex | null;
  readonly status: WorkspaceIndexStatus;
}

export interface OpenedWorkspaceStorage {
  readonly provider: FileSystemProvider;
  release(): Promise<void>;
}

export interface OtherWorkspaceIndexesOptions {
  /** A workspace's storage, opened without asking anyone; null when it cannot be. */
  open(workspaceId: string): Promise<OpenedWorkspaceStorage | null>;
  /** An index over that storage, not started. */
  createIndex(workspaceId: string, provider: FileSystemProvider): Promise<WorkspaceIndex | null>;
  readonly maxConcurrentWalks?: number;
  readonly lingerMs?: number;
  /** Longest one walk holds its turn, so a stuck one cannot stall the rest. */
  readonly walkTurnMs?: number;
  /** Status changes are published at most this often. */
  readonly publishMs?: number;
}

interface Entry {
  workspace: OtherWorkspace;
  state: OtherWorkspaceIndexState;
  index: WorkspaceIndex | null;
  release: (() => Promise<void>) | null;
  unsubscribe: (() => void) | null;
  /** Holds one of the walk turns. */
  walking: boolean;
  turnTimer: ReturnType<typeof setTimeout> | null;
  /** Advances on close, so an open still in flight knows it is stale. */
  generation: number;
}

function walkDone(status: WorkspaceIndexStatus): boolean {
  return (
    status.listed ||
    status.phase === 'ready' ||
    status.phase === 'error' ||
    status.phase === 'disposed'
  );
}

export class OtherWorkspaceIndexes {
  private workspaces: readonly OtherWorkspace[] = [];
  private active: string | null = null;
  private enabled = false;
  private paused = false;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly OtherWorkspaceIndex[] = [];
  private lingerTimer: ReturnType<typeof setTimeout> | null = null;
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly maxConcurrentWalks: number;
  private readonly lingerMs: number;
  private readonly walkTurnMs: number;
  private readonly publishMs: number;

  constructor(private readonly options: OtherWorkspaceIndexesOptions) {
    this.maxConcurrentWalks = options.maxConcurrentWalks ?? 2;
    this.lingerMs = options.lingerMs ?? 60_000;
    this.walkTurnMs = options.walkTurnMs ?? 30_000;
    this.publishMs = options.publishMs ?? 250;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): readonly OtherWorkspaceIndex[] => this.snapshot;

  /** Every workspace on the device that could be searched, the open one included or not. */
  setWorkspaces(workspaces: readonly OtherWorkspace[]): void {
    this.workspaces = workspaces;
    this.reconcile();
  }

  /** The open workspace: its index is the shell's, so any held here is released now. */
  setActive(workspaceId: string | null): void {
    if (this.active === workspaceId) return;
    this.active = workspaceId;
    this.reconcile();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      if (this.lingerTimer !== null) clearTimeout(this.lingerTimer);
      this.lingerTimer = null;
    } else {
      this.lingerTimer = setTimeout(() => {
        this.lingerTimer = null;
        if (this.enabled) return;
        for (const entry of this.entries.values()) this.close(entry);
        this.publishNow();
      }, this.lingerMs);
    }
    this.reconcile();
  }

  /** Stop provider reads while the page is hidden. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    for (const entry of this.entries.values()) {
      entry.index?.setPaused(paused);
      if (!paused) entry.index?.refresh();
    }
  }

  /**
   * Release every index and forget the workspaces, as when first made. Not
   * final, so a remount (React's StrictMode) can set it up again.
   */
  reset(): void {
    if (this.lingerTimer !== null) clearTimeout(this.lingerTimer);
    this.lingerTimer = null;
    for (const entry of this.entries.values()) this.close(entry);
    this.entries.clear();
    this.workspaces = [];
    this.active = null;
    this.enabled = false;
    this.publishNow();
  }

  private reconcile(): void {
    const wanted = new Map<string, OtherWorkspace>();
    for (const workspace of this.workspaces) {
      if (workspace.id !== this.active) wanted.set(workspace.id, workspace);
    }
    for (const [id, entry] of this.entries) {
      if (wanted.has(id)) continue;
      this.close(entry);
      this.entries.delete(id);
    }
    // In the listed order, so the walks start with the first listed.
    const ordered = new Map<string, Entry>();
    for (const [id, workspace] of wanted) {
      const entry = this.entries.get(id) ?? {
        workspace,
        state: 'idle' as const,
        index: null,
        release: null,
        unsubscribe: null,
        walking: false,
        turnTimer: null,
        generation: 0,
      };
      entry.workspace = workspace;
      if (this.enabled && entry.state === 'idle') entry.state = 'waiting';
      // Turned off: nothing new opens, and what is open lingers.
      if (!this.enabled && entry.state === 'waiting') entry.state = 'idle';
      ordered.set(id, entry);
    }
    this.entries.clear();
    for (const [id, entry] of ordered) this.entries.set(id, entry);
    this.pump();
    this.publishNow();
  }

  private pump(): void {
    if (!this.enabled) return;
    let walking = 0;
    for (const entry of this.entries.values()) if (entry.walking) walking += 1;
    for (const entry of this.entries.values()) {
      if (walking >= this.maxConcurrentWalks) break;
      if (entry.state !== 'waiting') continue;
      walking += 1;
      void this.openEntry(entry);
    }
  }

  private takeTurn(entry: Entry): void {
    entry.walking = true;
    entry.turnTimer = setTimeout(() => this.endTurn(entry), this.walkTurnMs);
  }

  private endTurn(entry: Entry): void {
    if (!entry.walking) return;
    entry.walking = false;
    if (entry.turnTimer !== null) clearTimeout(entry.turnTimer);
    entry.turnTimer = null;
    this.pump();
  }

  private async openEntry(entry: Entry): Promise<void> {
    entry.state = 'opening';
    this.takeTurn(entry);
    const generation = entry.generation;
    const id = entry.workspace.id;
    // Closed (released, reset, or now the open workspace) while it opened.
    const stale = () => entry.generation !== generation || this.entries.get(id) !== entry;
    let opened: OpenedWorkspaceStorage | null = null;
    let index: WorkspaceIndex | null = null;
    try {
      opened = await this.options.open(id);
      if (opened && !stale()) index = await this.options.createIndex(id, opened.provider);
    } catch {
      index = null;
    }
    if (stale()) {
      index?.dispose();
      await opened?.release().catch(() => undefined);
      return;
    }
    if (!opened || !index) {
      await opened?.release().catch(() => undefined);
      entry.state = 'unavailable';
      this.endTurn(entry);
      this.publishNow();
      return;
    }
    const ready = index;
    entry.index = ready;
    entry.release = opened.release.bind(opened);
    entry.state = 'open';
    entry.unsubscribe = ready.subscribe(() => {
      if (entry.walking && walkDone(ready.getStatus())) this.endTurn(entry);
      this.schedulePublish();
    });
    if (this.paused) ready.setPaused(true);
    ready.start();
    if (walkDone(ready.getStatus())) this.endTurn(entry);
    this.publishNow();
  }

  private close(entry: Entry): void {
    entry.generation += 1;
    entry.unsubscribe?.();
    entry.unsubscribe = null;
    // Synchronous: the worker ends, and with it its hold on the stored index.
    entry.index?.dispose();
    entry.index = null;
    const release = entry.release;
    entry.release = null;
    if (release) void release().catch(() => undefined);
    entry.walking = false;
    if (entry.turnTimer !== null) clearTimeout(entry.turnTimer);
    entry.turnTimer = null;
    entry.state = 'idle';
  }

  private schedulePublish(): void {
    if (this.publishTimer !== null) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = null;
      this.publishNow();
    }, this.publishMs);
  }

  private publishNow(): void {
    if (this.publishTimer !== null) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.snapshot = [...this.entries.values()].map((entry) => ({
      workspaceId: entry.workspace.id,
      name: entry.workspace.name,
      state: entry.state,
      index: entry.index,
      status: entry.index ? entry.index.getStatus() : IDLE_WORKSPACE_INDEX_STATUS,
    }));
    for (const listener of this.listeners) listener();
  }
}
