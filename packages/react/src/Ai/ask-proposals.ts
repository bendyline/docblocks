/**
 * The state behind Ask's suggestions after a plain chat answer: per
 * conversation, the proposals for each answer. Kept per session rather than
 * in a component, so they survive the panel remounting when a note opens.
 */

import type { AppliedAction, ProposedAction } from './chat-actions.js';
import type { WorkspaceAskSession } from './workspace-ask.js';

/** What the shell does with a confirmed action. */
export interface AskActions {
  /** Carry it out; null when it did not happen (the shell has already said why). */
  run(action: ProposedAction): Promise<AppliedAction | null>;
  /** Open a document an action created. */
  open(path: string): void;
}

export type EntryState = 'offered' | 'running' | 'done' | 'skipped' | 'failed';

export interface ProposalEntry {
  readonly action: ProposedAction;
  readonly state: EntryState;
  readonly path: string | null;
}

export type TurnProposals =
  | { readonly status: 'thinking'; readonly controller: AbortController }
  | { readonly status: 'ready'; readonly entries: readonly ProposalEntry[] }
  | { readonly status: 'none' }
  | { readonly status: 'error'; readonly message: string };

export interface ProposalSnapshot {
  readonly turns: ReadonlyMap<number, TurnProposals>;
}

export interface ProposalStore {
  getSnapshot(): ProposalSnapshot;
  subscribe(listener: () => void): () => void;
  set(turnId: number, proposals: TurnProposals | null): void;
  /** Change one card, if the turn's proposals are still the ones it was made from. */
  updateEntry(turnId: number, index: number, change: Partial<ProposalEntry>): void;
  /**
   * Start one card: only one that is offered, or failed and being tried
   * again. Marks it running and returns its action, or null when it may not
   * run now (skipped, done, or already running from another click or "Do
   * all").
   */
  claim(turnId: number, index: number): ProposedAction | null;
  reset(): void;
}

export function createProposalStore(): ProposalStore {
  let snapshot: ProposalSnapshot = { turns: new Map() };
  const listeners = new Set<() => void>();
  const publish = (next: ProposalSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const updateEntry = (turnId: number, index: number, change: Partial<ProposalEntry>) => {
    const current = snapshot.turns.get(turnId);
    if (current?.status !== 'ready' || !current.entries[index]) return;
    const entries = current.entries.map((entry, at) =>
      at === index ? { ...entry, ...change } : entry,
    );
    const turns = new Map(snapshot.turns);
    turns.set(turnId, { status: 'ready', entries });
    publish({ ...snapshot, turns });
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(turnId, proposals) {
      const turns = new Map(snapshot.turns);
      if (proposals) turns.set(turnId, proposals);
      else turns.delete(turnId);
      publish({ ...snapshot, turns });
    },
    updateEntry,
    claim(turnId, index) {
      // Checked and marked in one synchronous step, so two callers cannot both start it.
      const current = snapshot.turns.get(turnId);
      const entry = current?.status === 'ready' ? current.entries[index] : undefined;
      if (!entry || (entry.state !== 'offered' && entry.state !== 'failed')) return null;
      updateEntry(turnId, index, { state: 'running' });
      return entry.action;
    },
    reset() {
      for (const proposals of snapshot.turns.values()) {
        if (proposals.status === 'thinking') proposals.controller.abort();
      }
      publish({ turns: new Map() });
    },
  };
}

const stores = new WeakMap<WorkspaceAskSession, ProposalStore>();

export function proposalStoreFor(session: WorkspaceAskSession): ProposalStore {
  let store = stores.get(session);
  if (!store) {
    store = createProposalStore();
    stores.set(session, store);
  }
  return store;
}

/** Forget a conversation's proposals: a new conversation starts with none. */
export function resetAskProposals(session: WorkspaceAskSession): void {
  stores.get(session)?.reset();
}
