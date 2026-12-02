/**
 * The workspace search query, held outside React state so the sidebar's
 * search pane and Home's search box can share it: typing in either shows in
 * both, and only the two fields re-render as it changes, not the shell.
 */

import { useSyncExternalStore } from 'react';

export interface SearchTextStore {
  get(): string;
  set(text: string): void;
  subscribe(listener: () => void): () => void;
}

export function createSearchTextStore(initial = ''): SearchTextStore {
  let text = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => text,
    set(next) {
      if (next === text) return;
      text = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The store's text, re-rendering as it changes. */
export function useSearchText(store: SearchTextStore): string {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
