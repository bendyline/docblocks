import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  WorkspaceIndex,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
} from '@bendyline/docblocks/workspace-index';
import {
  RANKED_PASSAGE_LIMIT,
  RANKED_PASSAGES_PER_DOCUMENT,
  rankedSearchResult,
} from './ranked-results.js';

export interface WorkspaceSearchState {
  readonly result: WorkspaceSearchResult | null;
  /** A search for the current query has not reported yet. */
  readonly searching: boolean;
}

const EMPTY: WorkspaceSearchState = { result: null, searching: false };
const SEARCHING: WorkspaceSearchState = { result: null, searching: true };
const QUERY_DEBOUNCE_MS = 200;
/** Throttle, not debounce: the index publishes every 250 ms while analyzing. */
const INDEX_REFRESH_MS = 750;

/** `literal` finds the exact text; `ranked` finds the best passages for the words. */
export type WorkspaceSearchMode = 'literal' | 'ranked';

interface RunnerQuery {
  readonly text: string;
  readonly matchCase: boolean;
  readonly wholeWord: boolean;
  readonly mode: WorkspaceSearchMode;
}

/**
 * One index's searches: debounced while typing, the previous one cancelled
 * by the next, and re-run (throttled) as the index fills in or changes.
 */
class SearchRunner {
  private query: RunnerQuery | null = null;
  private controller: AbortController | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly index: WorkspaceIndex,
    private readonly publish: (state: WorkspaceSearchState) => void,
  ) {}

  setQuery(query: RunnerQuery): void {
    if (this.disposed) return;
    this.cancel();
    if (!query.text.trim()) {
      this.query = null;
      this.publish(EMPTY);
      return;
    }
    this.query = query;
    // A row's open request uses the current query and workspace. Keeping the
    // previous result here lets it open an unrelated path during the debounce.
    this.publish(SEARCHING);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.run();
    }, QUERY_DEBOUNCE_MS);
  }

  /** The index changed: search again soon, if there is a query. */
  changed(): void {
    if (this.disposed || this.query === null || this.refreshTimer !== null) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.run();
    }, INDEX_REFRESH_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.query = null;
    this.cancel();
  }

  private cancel(): void {
    this.controller?.abort();
    this.controller = null;
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.debounceTimer = null;
    this.refreshTimer = null;
  }

  private run(): void {
    const query = this.query;
    if (this.disposed || query === null) return;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const { index } = this;
    const { text, matchCase, wholeWord, mode } = query;
    const search: Promise<WorkspaceSearchResult> =
      mode === 'ranked' && index.find
        ? index
            .find(text, {
              limit: RANKED_PASSAGE_LIMIT,
              perDocument: RANKED_PASSAGES_PER_DOCUMENT,
              prefix: true,
            })
            .then((hits) => rankedSearchResult(hits, (path) => index.getDocument(path)))
        : index.search({ text, matchCase, wholeWord }, { signal: controller.signal });
    search.then(
      (result) => {
        if (this.controller === controller) this.publish({ result, searching: false });
      },
      () => {
        if (this.controller === controller) this.publish({ result: null, searching: false });
      },
    );
  }
}

function runnerQuery(query: WorkspaceSearchQuery, mode: WorkspaceSearchMode): RunnerQuery {
  return {
    text: query.text,
    matchCase: query.matchCase ?? false,
    wholeWord: query.wholeWord ?? false,
    mode,
  };
}

/**
 * Run a workspace search for `query`, debounced while typing, and re-run it
 * as the index fills in or changes so open results stay current.
 */
export function useWorkspaceSearch(
  index: WorkspaceIndex | null,
  generation: number,
  query: WorkspaceSearchQuery,
  mode: WorkspaceSearchMode = 'literal',
): WorkspaceSearchState {
  const sources = useMemo(() => [{ key: '', index, generation }], [index, generation]);
  const states = useWorkspacesSearch(sources, query, mode);
  return states.get('') ?? EMPTY;
}

/** One index to search, under a key that is stable for as long as it is searched. */
export interface WorkspaceSearchSource {
  readonly key: string;
  readonly index: WorkspaceIndex | null;
  /** The index's `status.generation`: its change signal. */
  readonly generation: number;
}

interface RunnerEntry {
  readonly index: WorkspaceIndex;
  readonly runner: SearchRunner;
  generation: number;
}

/**
 * `useWorkspaceSearch` over several indexes at once (every workspace on the
 * device, say): one state per source key. A source whose index is replaced
 * starts over, so its old matches are never offered for the new index.
 */
export function useWorkspacesSearch(
  sources: readonly WorkspaceSearchSource[],
  query: WorkspaceSearchQuery,
  mode: WorkspaceSearchMode = 'literal',
): ReadonlyMap<string, WorkspaceSearchState> {
  const [states, setStates] = useState<ReadonlyMap<string, WorkspaceSearchState>>(() => new Map());
  const runnersRef = useRef(new Map<string, RunnerEntry>());
  const current = runnerQuery(query, mode);
  const queryRef = useRef(current);
  queryRef.current = current;
  const { text, matchCase, wholeWord } = current;

  // Start, replace and stop runners to match the sources, and tell each whose
  // index changed. Cheap when nothing did.
  useEffect(() => {
    const runners = runnersRef.current;
    const wanted = new Map<string, WorkspaceSearchSource>();
    for (const source of sources) if (source.index) wanted.set(source.key, source);
    // Gone entirely; a replaced index's new runner overwrites its key itself.
    const dropped: string[] = [];
    for (const [key, entry] of runners) {
      if (wanted.get(key)?.index === entry.index) continue;
      entry.runner.dispose();
      runners.delete(key);
      if (!wanted.has(key)) dropped.push(key);
    }
    for (const [key, source] of wanted) {
      const existing = runners.get(key);
      if (existing) {
        if (existing.generation !== source.generation) {
          existing.generation = source.generation;
          existing.runner.changed();
        }
        continue;
      }
      const runner = new SearchRunner(source.index!, (state) =>
        setStates((previous) => {
          if (previous.get(key) === state) return previous;
          return new Map(previous).set(key, state);
        }),
      );
      runners.set(key, { index: source.index!, runner, generation: source.generation });
      runner.setQuery(queryRef.current);
    }
    if (dropped.length > 0) {
      setStates((previous) => {
        if (!dropped.some((key) => previous.has(key))) return previous;
        const next = new Map(previous);
        for (const key of dropped) next.delete(key);
        return next;
      });
    }
  }, [sources]);

  useEffect(() => {
    for (const { runner } of runnersRef.current.values()) runner.setQuery(queryRef.current);
  }, [text, matchCase, wholeWord, mode]);

  useEffect(
    () => () => {
      for (const { runner } of runnersRef.current.values()) runner.dispose();
      runnersRef.current.clear();
    },
    [],
  );

  return states;
}
