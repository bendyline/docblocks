/**
 * Sidebar workspace search: literal matches across every indexed document,
 * grouped by document with line snippets. Results stay visible while matches
 * are opened, and the panel keeps its state while the Files view is shown.
 *
 * With All workspaces on, the device's other workspaces are searched too and
 * each workspace's matches are grouped under it, the open workspace first.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type {
  WorkspaceIndex,
  WorkspaceIndexStatus,
  WorkspaceSearchDocument,
  WorkspaceSearchLineMatch,
  WorkspaceSearchResult,
} from '@bendyline/docblocks/workspace-index';
import { HighlightedText } from '../components/HighlightedText.js';
import { AllWorkspacesIcon, DisclosureIcon, FilesIcon } from '../icons.js';
import type {
  OtherWorkspaceIndex,
  OtherWorkspaceIndexState,
} from '../WorkspaceIndex/other-workspace-indexes.js';
import { matchedWord } from './ranked-results.js';
import { createSearchTextStore, useSearchText, type SearchTextStore } from './search-text-store.js';
import {
  useWorkspacesSearch,
  type WorkspaceSearchMode,
  type WorkspaceSearchSource,
  type WorkspaceSearchState,
} from './useWorkspaceSearch.js';

export interface WorkspaceSearchOpenRequest {
  /** The workspace the document is in; absent for the open workspace. */
  readonly workspaceId?: string;
  readonly path: string;
  /** The line chosen, or null when the document row itself was opened. */
  readonly match: WorkspaceSearchLineMatch | null;
  readonly query: string;
  readonly matchCase: boolean;
  readonly wholeWord: boolean;
}

/** Searching the device's other workspaces besides the open one. */
export interface WorkspaceSearchScope {
  /** Every workspace is searched, not only the open one. */
  readonly all: boolean;
  readonly onAllChange: (all: boolean) => void;
  /** The open workspace's name, over its own matches. */
  readonly workspaceName: string;
  /** The other workspaces, with their indexes while `all` is on. None: nothing to offer. */
  readonly others: readonly OtherWorkspaceIndex[];
}

export interface WorkspaceSearchPanelProps {
  readonly inline?: boolean;
  readonly index: WorkspaceIndex | null;
  readonly status: WorkspaceIndexStatus;
  readonly hidden: boolean;
  /** Advances each time the search shortcut asks for the query field. */
  readonly focusRequest: number;
  /**
   * Where the query lives, when it is shared with another field (Home's
   * search box): typing in either shows in both. Without one the panel keeps
   * its own.
   */
  readonly textStore?: SearchTextStore;
  readonly onOpen: (request: WorkspaceSearchOpenRequest) => void;
  readonly onShowFiles: () => void;
  /** Semantic search's coverage, while Best matches also ranks by meaning. */
  readonly semantic?: { readonly total: number; readonly embedded: number } | null;
  /** Offers All workspaces when there are others to search. */
  readonly scope?: WorkspaceSearchScope | null;
}

/** The open workspace's key among the searched sources. */
const OPEN_WORKSPACE = '';

interface Source {
  readonly key: string;
  /** Null for the open workspace. */
  readonly workspaceId: string | null;
  readonly name: string;
  readonly index: WorkspaceIndex | null;
  readonly status: WorkspaceIndexStatus;
  readonly state: OtherWorkspaceIndexState;
}

interface Group {
  readonly source: Source;
  readonly result: WorkspaceSearchResult;
}

type Row =
  | {
      readonly kind: 'workspace';
      readonly key: string;
      readonly group: Group;
      readonly level: number;
      readonly position: number;
      readonly setSize: number;
      readonly parentKey: null;
    }
  | {
      readonly kind: 'document';
      readonly key: string;
      readonly group: Group;
      readonly document: WorkspaceSearchDocument;
      readonly level: number;
      readonly position: number;
      readonly setSize: number;
      readonly parentKey: string | null;
    }
  | {
      readonly kind: 'line';
      readonly key: string;
      readonly group: Group;
      readonly document: WorkspaceSearchDocument;
      readonly match: WorkspaceSearchLineMatch;
      readonly level: number;
      readonly position: number;
      readonly setSize: number;
      readonly parentKey: string;
    };

function plural(count: number, noun: string): string {
  if (count === 1) return `${count} ${noun}`;
  return `${count} ${noun}${/(?:ch|sh|s|x)$/u.test(noun) ? 'es' : 's'}`;
}

/**
 * What a result counts as found: each match in the text, plus one for each
 * document listed only because its title or file name matched. Without the
 * name hits, a workspace whose documents all matched by name would count 0
 * over rows the reader can plainly see.
 */
function resultCount(result: WorkspaceSearchResult): number {
  const nameOnly = result.documents.filter((document) => document.matchCount === 0).length;
  return result.totalMatches + nameOnly;
}

function statusText(
  index: WorkspaceIndex | null,
  status: WorkspaceIndexStatus,
  query: string,
  result: WorkspaceSearchResult | null,
  searching: boolean,
  mode: WorkspaceSearchMode,
  semantic: WorkspaceSearchPanelProps['semantic'],
): string {
  if (!index) return 'Search is not available for this workspace.';
  if (status.error) return status.error;
  const indexing =
    status.pendingCount > 0
      ? ` Indexing ${status.documentCount - status.pendingCount} of ${status.documentCount}…`
      : '';
  if (!query.trim()) {
    return status.listed
      ? `Search ${plural(status.documentCount, 'document')}.${indexing}`
      : 'Listing workspace…';
  }
  if (!result) return searching ? 'Searching…' : '';
  if (result.totalDocuments === 0) return `No results.${indexing}`;
  if (mode === 'ranked') {
    // Word matches are always complete; meaning fills in as passages are prepared.
    const meaning =
      semantic && semantic.total > 0 && semantic.embedded < semantic.total
        ? ` Matching by meaning in ${Math.floor((semantic.embedded / semantic.total) * 100)}% so far.`
        : '';
    return `${plural(resultCount(result), 'passage')} in ${plural(result.totalDocuments, 'document')}, best first.${meaning}${indexing}`;
  }
  const found = `${plural(resultCount(result), 'result')} in ${plural(result.totalDocuments, 'document')}`;
  const shown =
    result.truncated && result.documents.length < result.totalDocuments
      ? ` (showing the first ${result.documents.length})`
      : result.truncated
        ? ' (more not counted)'
        : '';
  return `${found}${shown}.${indexing}`;
}

/** The status line over every workspace: what was found, and what is not searched yet. */
function allStatusText(
  sources: readonly Source[],
  states: ReadonlyMap<string, WorkspaceSearchState>,
  query: string,
  mode: WorkspaceSearchMode,
): string {
  const open = sources.filter((source) => source.index !== null && !source.status.error);
  const opening = sources.filter(
    (source) => source.state === 'waiting' || source.state === 'opening',
  ).length;
  const notSearched = sources
    .filter((source) => source.state === 'unavailable' || source.status.error)
    .map((source) => `“${source.name}”`);
  const documents = open.reduce((sum, source) => sum + source.status.documentCount, 0);
  const pending = open.reduce((sum, source) => sum + source.status.pendingCount, 0);
  const notes = [
    opening > 0 ? `Opening ${plural(opening, 'more workspace')}…` : '',
    pending > 0 ? `Indexing ${documents - pending} of ${documents}…` : '',
    notSearched.length > 0 ? `Not searched: ${notSearched.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .map((note) => ` ${note}`)
    .join('');
  if (!query.trim()) {
    return open.some((source) => source.status.listed)
      ? `Search ${plural(documents, 'document')} in ${plural(open.length, 'workspace')}.${notes}`
      : `Listing workspaces…${notes}`;
  }
  let totalDocuments = 0;
  let totalMatches = 0;
  let workspaces = 0;
  let truncated = false;
  let searching = false;
  for (const source of open) {
    const state = states.get(source.key);
    if (state?.searching) searching = true;
    const result = state?.result;
    if (!result || result.totalDocuments === 0) continue;
    totalDocuments += result.totalDocuments;
    totalMatches += resultCount(result);
    workspaces += 1;
    if (result.truncated) truncated = true;
  }
  if (totalDocuments === 0) return searching ? 'Searching…' : `No results.${notes}`;
  const across = `in ${plural(totalDocuments, 'document')} across ${plural(workspaces, 'workspace')}`;
  if (mode === 'ranked') {
    return `${plural(totalMatches, 'passage')} ${across}, best first in each.${notes}`;
  }
  return `${plural(totalMatches, 'result')} ${across}${truncated ? ' (more not shown)' : ''}.${notes}`;
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

export function WorkspaceSearchPanel({
  inline = false,
  index,
  status,
  hidden,
  focusRequest,
  textStore,
  onOpen,
  onShowFiles,
  semantic = null,
  scope = null,
}: WorkspaceSearchPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const [ownTextStore] = useState(createSearchTextStore);
  const store = textStore ?? ownTextStore;
  const text = useSearchText(store);
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [bestMatches, setBestMatches] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  // Ranking needs the index's full-text store; without it the toggle is not offered.
  const mode: WorkspaceSearchMode = bestMatches && status.ranked === true ? 'ranked' : 'literal';
  const query = useMemo(() => ({ text, matchCase, wholeWord }), [text, matchCase, wholeWord]);
  const searchAll = scope !== null && scope.all && scope.others.length > 0;

  const sources = useMemo<readonly Source[]>(() => {
    const own: Source = {
      key: OPEN_WORKSPACE,
      workspaceId: null,
      name: scope?.workspaceName ?? '',
      index,
      status,
      state: index ? 'open' : 'unavailable',
    };
    if (!searchAll || !scope) return [own];
    return [
      own,
      ...scope.others.map((other) => ({
        key: other.workspaceId,
        workspaceId: other.workspaceId,
        name: other.name,
        index: other.index,
        status: other.status,
        state: other.state,
      })),
    ];
  }, [index, status, scope, searchAll]);
  const searchSources = useMemo<readonly WorkspaceSearchSource[]>(
    () =>
      sources.map((source) => ({
        key: source.key,
        index: source.index,
        generation: source.status.generation,
      })),
    [sources],
  );
  const states = useWorkspacesSearch(searchSources, query, mode);
  const own = states.get(OPEN_WORKSPACE);

  useEffect(() => {
    if (focusRequest === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  // A new query starts with every document expanded.
  useEffect(() => {
    setCollapsed(new Set());
  }, [text, matchCase, wholeWord, mode, searchAll]);

  const groups = useMemo<Group[]>(
    () =>
      sources.flatMap((source) => {
        const result = states.get(source.key)?.result;
        return result && result.documents.length > 0 ? [{ source, result }] : [];
      }),
    [sources, states],
  );

  const rows = useMemo<Row[]>(() => {
    const flat: Row[] = [];
    const base = searchAll ? 2 : 1;
    for (const [groupPosition, group] of groups.entries()) {
      let parentKey: string | null = null;
      if (searchAll) {
        parentKey = `w:${group.source.key}`;
        flat.push({
          kind: 'workspace',
          key: parentKey,
          group,
          level: 1,
          position: groupPosition,
          setSize: groups.length,
          parentKey: null,
        });
        if (collapsed.has(parentKey)) continue;
      }
      const { documents } = group.result;
      for (const [position, document] of documents.entries()) {
        const documentKey = `d:${group.source.key}:${document.path}`;
        flat.push({
          kind: 'document',
          key: documentKey,
          group,
          document,
          level: base,
          position,
          setSize: documents.length,
          parentKey,
        });
        if (collapsed.has(documentKey)) continue;
        document.matches.forEach((match, matchPosition) =>
          flat.push({
            kind: 'line',
            key: `l:${group.source.key}:${document.path}:${matchPosition}`,
            group,
            document,
            match,
            level: base + 1,
            position: matchPosition,
            setSize: document.matches.length,
            parentKey: documentKey,
          }),
        );
      }
    }
    return flat;
  }, [groups, collapsed, searchAll]);

  const tabStop = rows.some((row) => row.key === focusedKey) ? focusedKey : (rows[0]?.key ?? null);

  const focusRow = (key: string) => {
    setFocusedKey(key);
    rowRefs.current.get(key)?.focus();
  };

  const open = (
    group: Group,
    document: WorkspaceSearchDocument,
    match: WorkspaceSearchLineMatch | null,
  ) => {
    const where = group.source.workspaceId ? { workspaceId: group.source.workspaceId } : {};
    onOpen(
      mode === 'ranked'
        ? // Find lands on the word the passage matched; ranking ignores case and word edges.
          {
            ...where,
            path: document.path,
            match,
            query: matchedWord(match ?? document.matches[0] ?? null, text),
            matchCase: false,
            wholeWord: false,
          }
        : { ...where, path: document.path, match, query: text, matchCase, wholeWord },
    );
  };

  const expandable = (row: Row) =>
    row.kind === 'workspace' || (row.kind === 'document' && row.document.matches.length > 0);

  const toggle = (key: string, expand?: boolean) =>
    setCollapsed((current) => {
      const next = new Set(current);
      const shouldExpand = expand ?? next.has(key);
      if (shouldExpand) next.delete(key);
      else next.add(key);
      return next;
    });

  const onTreeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const position = rows.findIndex((row) => row.key === tabStop);
    const row = rows[position];
    if (!row) return;
    const isExpandable = expandable(row);
    const expanded = isExpandable && !collapsed.has(row.key);
    switch (event.key) {
      case 'ArrowDown':
        if (position < rows.length - 1) focusRow(rows[position + 1]!.key);
        break;
      case 'ArrowUp':
        if (position > 0) focusRow(rows[position - 1]!.key);
        break;
      case 'Home':
        focusRow(rows[0]!.key);
        break;
      case 'End':
        focusRow(rows[rows.length - 1]!.key);
        break;
      case 'ArrowRight':
        if (isExpandable && !expanded) toggle(row.key, true);
        else if (isExpandable && rows[position + 1]) focusRow(rows[position + 1]!.key);
        break;
      case 'ArrowLeft':
        if (isExpandable && expanded) toggle(row.key, false);
        else if (row.parentKey) focusRow(row.parentKey);
        break;
      case 'Enter':
      case ' ':
        if (row.kind === 'workspace') toggle(row.key);
        else open(row.group, row.document, row.kind === 'line' ? row.match : null);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const searchLabel = searchAll ? 'Search all workspaces' : 'Search workspace';

  return (
    <section
      className="db-search-panel"
      hidden={hidden}
      aria-label={searchLabel}
      data-search-mode={mode}
      data-search-scope={searchAll ? 'all' : 'workspace'}
      data-index-persistence={status.persistence ?? 'memory'}
    >
      {!inline && (
        <>
          <div className="db-explorer-toolbar">
            <span className="db-explorer-title">Search</span>
            <div className="db-explorer-actions">
              <button
                type="button"
                className="db-explorer-btn"
                onClick={onShowFiles}
                title="Show files"
                aria-label="Show files"
              >
                <FilesIcon />
              </button>
            </div>
          </div>
          <div className="db-search-form" role="search">
            <input
              ref={inputRef}
              className="db-search-input"
              type="search"
              aria-label={searchLabel}
              placeholder={searchAll ? 'Search all workspaces' : 'Search'}
              spellCheck={false}
              value={text}
              onChange={(event) => store.set(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && rows[0]) {
                  event.preventDefault();
                  focusRow(rows[0].key);
                }
              }}
            />
            <button
              type="button"
              className="db-search-toggle"
              aria-pressed={matchCase}
              aria-label="Match case"
              title="Match case"
              disabled={mode === 'ranked'}
              onClick={() => setMatchCase((value) => !value)}
            >
              Aa
            </button>
            <button
              type="button"
              className="db-search-toggle db-search-toggle--word"
              aria-pressed={wholeWord}
              aria-label="Match whole word"
              title="Match whole word"
              disabled={mode === 'ranked'}
              onClick={() => setWholeWord((value) => !value)}
            >
              ab
            </button>
            {status.ranked === true && (
              <button
                type="button"
                className="db-search-toggle db-search-toggle--ranked"
                aria-pressed={mode === 'ranked'}
                aria-label="Best matches"
                title="Best matches: the passages that best fit your words, wherever they are"
                onClick={() => setBestMatches((value) => !value)}
              >
                ≈
              </button>
            )}
            {scope && scope.others.length > 0 && (
              <button
                type="button"
                className="db-search-toggle db-search-toggle--scope"
                aria-pressed={scope.all}
                aria-label="All workspaces"
                title="All workspaces: search every workspace on this device, not only the open one"
                onClick={() => scope.onAllChange(!scope.all)}
              >
                <AllWorkspacesIcon />
              </button>
            )}
          </div>
        </>
      )}
      <p className="db-search-status" role="status">
        {searchAll
          ? allStatusText(sources, states, text, mode)
          : statusText(
              index,
              status,
              text,
              own?.result ?? null,
              own?.searching ?? false,
              mode,
              semantic,
            )}
      </p>
      <div
        className={searchAll ? 'db-search-results db-search-results--grouped' : 'db-search-results'}
        role="tree"
        aria-label="Search results"
        onKeyDown={onTreeKeyDown}
      >
        {rows.map((row) => {
          const common = {
            ref: (element: HTMLDivElement | null) => {
              if (element) rowRefs.current.set(row.key, element);
              else rowRefs.current.delete(row.key);
            },
            role: 'treeitem',
            tabIndex: row.key === tabStop ? 0 : -1,
            onFocus: () => setFocusedKey(row.key),
            'aria-level': row.level,
            'aria-setsize': row.setSize,
            'aria-posinset': row.position + 1,
          } as const;
          if (row.kind === 'workspace') {
            const { source, result } = row.group;
            const count = resultCount(result);
            return (
              <div
                key={row.key}
                {...common}
                className="db-search-workspace"
                aria-expanded={!collapsed.has(row.key)}
                data-open-workspace={source.workspaceId === null ? 'true' : undefined}
                onClick={() => toggle(row.key)}
              >
                <span className="db-search-chevron" aria-hidden="true">
                  <DisclosureIcon />
                </span>
                <span className="db-search-workspace-name">{source.name}</span>
                <span
                  className="db-search-count"
                  aria-label={plural(count, mode === 'ranked' ? 'passage' : 'match')}
                >
                  {count}
                </span>
              </div>
            );
          }
          if (row.kind === 'document') {
            const { document, group } = row;
            const hasMatches = document.matches.length > 0;
            const expanded = hasMatches && !collapsed.has(row.key);
            return (
              <div
                key={row.key}
                {...common}
                className="db-search-document"
                aria-expanded={hasMatches ? expanded : undefined}
                onClick={() => open(group, document, null)}
              >
                <span
                  className="db-search-chevron"
                  aria-hidden="true"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (hasMatches) toggle(row.key);
                  }}
                >
                  {hasMatches ? <DisclosureIcon /> : null}
                </span>
                <span className="db-search-document-title">
                  <HighlightedText text={document.title} ranges={document.titleRanges} />
                </span>
                <span className="db-search-document-path">
                  {document.path
                    .split('/')
                    .pop()
                    ?.replace(/\.[^.]+$/, '') === document.title
                    ? folderOf(document.path)
                    : document.path}
                </span>
                {document.matchCount > 0 && (
                  <span
                    className="db-search-count"
                    aria-label={plural(document.matchCount, 'match')}
                  >
                    {document.matchCount}
                  </span>
                )}
              </div>
            );
          }
          const { match, document, group } = row;
          return (
            <div
              key={row.key}
              {...common}
              className="db-search-line"
              onClick={() => open(group, document, match)}
            >
              <span className="db-search-line-number">{match.line}</span>
              <span className="db-search-snippet">
                <HighlightedText text={match.snippet} ranges={match.ranges} />
              </span>
            </div>
          );
        })}
      </div>
      {groups.some((group) => group.result.documents.some((document) => document.moreMatches)) && (
        <p className="db-search-more">Some documents have more matches; open them to see all.</p>
      )}
    </section>
  );
}
