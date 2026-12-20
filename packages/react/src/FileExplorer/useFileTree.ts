/**
 * useFileTree — hook that reads from a FileSystemProvider,
 * maintains expanded/collapsed state, and provides CRUD operations.
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import {
  FsError,
  conflictCopyScope,
  fsErrorFromUnknown,
  getFileSystemProviderV2,
  moveFileSystemEntry,
  parseWorkspacePath,
  subscribeFileSystemChangeHints,
  workspacePathDirname,
  type FileSystemProvider,
  type FileSystemEntry,
  type FileSystemEntryMoveOptions,
  type FsErrorCode,
} from '@bendyline/docblocks/filesystem';

const DIRECTORY_NOT_FOUND_RETRY_DELAYS_MS = Object.freeze([40, 120] as const);
/**
 * Background re-reads after a retryable listing failure, or a listing with
 * files the provider could not read (a sync client briefly holding them).
 * Manual Retry stays available once these are spent.
 */
const AUTO_RETRY_DELAYS_MS = Object.freeze([1_000, 4_000, 15_000] as const);
/** How long reports that storage changed are left to settle before listing again. */
const CHANGE_HINT_SETTLE_MS = 400;
/**
 * The least time between two listings caused by such reports. A sync service
 * reports in bursts while it moves files, and on a phone every listing reads
 * the folder's files to version them; listing on each report would crowd out
 * the reads and saves the user is waiting for.
 */
const CHANGE_HINT_MIN_INTERVAL_MS = 5_000;

function normalisePath(path: string): string {
  return parseWorkspacePath(path);
}

function relocatePath(path: string, oldPath: string, newPath: string): string {
  const current = normalisePath(path);
  const oldNormalised = normalisePath(oldPath);
  if (current !== oldNormalised && !current.startsWith(`${oldNormalised}/`)) return path;
  const suffix = current.slice(oldNormalised.length);
  return `${newPath.replace(/\/+$/, '')}${suffix}`;
}

function ancestorPaths(path: string): string[] {
  const canonical = normalisePath(path);
  if (!canonical) return [];
  const segments = canonical.split('/');
  const prefix = /^[\\/]/u.test(path) ? '/' : '';
  return segments
    .slice(0, -1)
    .map((_, index) => `${prefix}${segments.slice(0, index + 1).join('/')}`);
}

function equivalentPathKeys(path: string): string[] {
  const canonical = normalisePath(path);
  return canonical ? [path, canonical, `/${canonical}`] : [path, canonical];
}

function hasEquivalentPath(paths: ReadonlySet<string>, path: string): boolean {
  return equivalentPathKeys(path).some((candidate) => paths.has(candidate));
}

function sameEntry(left: FileSystemEntry, right: FileSystemEntry): boolean {
  if (left.kind !== right.kind || left.name !== right.name || left.path !== right.path)
    return false;
  if (left.kind === 'file' && right.kind === 'file') {
    // A file can become readable again without its metadata changing.
    return (
      left.lastModified === right.lastModified &&
      left.readIssue?.code === right.readIssue?.code &&
      left.readIssue?.message === right.readIssue?.message
    );
  }
  return true;
}

function hasUnreadableFile(entries: readonly FileSystemEntry[]): boolean {
  return entries.some((entry) => entry.kind === 'file' && entry.readIssue !== undefined);
}

/**
 * Keep both the listing and its unchanged entries referentially stable. A
 * watcher can report several events for one native write, and provider reads
 * necessarily allocate fresh objects even when nothing visible changed.
 */
function reconcileEntries(
  current: FileSystemEntry[],
  incoming: readonly FileSystemEntry[],
): FileSystemEntry[] {
  const currentByPath = new Map(current.map((entry) => [entry.path, entry]));
  const reconciled = incoming.map((entry) => {
    const previous = currentByPath.get(entry.path);
    return previous && sameEntry(previous, entry) ? previous : entry;
  });
  return reconciled.length === current.length &&
    reconciled.every((entry, index) => entry === current[index])
    ? current
    : reconciled;
}

async function readProviderDirectory(
  provider: FileSystemProvider,
  path: string,
): Promise<FileSystemEntry[]> {
  const canonical = parseWorkspacePath(path);
  const readOnce = async (): Promise<FileSystemEntry[]> => {
    // FileExplorer is published: it still lists a provider written against
    // the text interface alone. Every built-in provider takes the v2 path.
    const providerV2 = getFileSystemProviderV2(provider);
    if (!providerV2) return provider.readDirectory(path);
    const entries = await providerV2.readDirectory(canonical);
    return entries.map((entry) => ({
      kind: entry.kind,
      name: entry.name,
      path: entry.path,
      ...(entry.kind === 'file' ? { lastModified: entry.lastModified } : {}),
      ...(entry.kind === 'file' && entry.readIssue ? { readIssue: entry.readIssue } : {}),
    }));
  };

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await readOnce();
    } catch (caught: unknown) {
      const error = directoryReadError(caught, canonical);
      const retryDelay = DIRECTORY_NOT_FOUND_RETRY_DELAYS_MS[attempt];
      if (error.code !== 'not-found' || retryDelay === undefined) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelay));
    }
  }
}

function directoryReadError(caught: unknown, requestedPath: string): FsError {
  const error = fsErrorFromUnknown(caught, { operation: 'list', path: requestedPath });
  if (error.path !== null) return error;
  return new FsError(error.code, error.message, {
    operation: error.operation ?? 'list',
    path: requestedPath,
    destinationPath: error.destinationPath ?? undefined,
    retryable: error.retryable,
  });
}

export interface FileTreeReadIssue {
  /** Directory whose listing was requested, in canonical workspace-relative form. */
  readonly directoryPath: string;
  /** Exact failing path supplied by the filesystem error. */
  readonly path: string;
  readonly code: FsErrorCode;
  readonly message: string;
  /** Whether another user-initiated attempt can reasonably succeed. */
  readonly retryable: boolean;
}

function readIssue(caught: unknown, directoryPath: string): FileTreeReadIssue {
  const canonical = parseWorkspacePath(directoryPath);
  const error = directoryReadError(caught, canonical);
  return Object.freeze({
    directoryPath: canonical,
    path: error.path ?? canonical,
    code: error.code,
    message: error.message,
    retryable: error.retryable || error.code === 'not-found',
  });
}

interface AutoRetryState {
  /** Background re-reads scheduled so far in this directory's current run. */
  attempts: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface FileTreeState {
  /** Flat list of entries for the current directory view. */
  entries: FileSystemEntry[];
  /** Set of expanded directory paths. */
  expanded: Set<string>;
  /** Currently selected path — file or directory (null if none). */
  selectedPath: string | null;
  /** Kind of the selected entry. */
  selectedKind: 'file' | 'directory' | null;
  /** Whether the tree is loading. */
  loading: boolean;
  /** Root provider/read/watch failure, retained for backwards compatibility. */
  error: string | null;
  /** Structured root failure, including its exact filesystem path. */
  rootIssue: FileTreeReadIssue | null;
  /** Failures scoped to expanded child directories. */
  childIssues: ReadonlyMap<string, FileTreeReadIssue>;
  /** Cached listings for expanded child directories. */
  childEntries: ReadonlyMap<string, FileSystemEntry[]>;
}

export interface FileTreeRevealOptions {
  /** Also select the entry. Defaults to true. */
  readonly select?: boolean;
}

export interface FileTreeActions {
  /** Toggle a directory's expanded state. */
  toggleExpand: (path: string) => void;
  /** Select a file or directory. */
  select: (path: string, kind: 'file' | 'directory') => void;
  /**
   * Select an entry and expand each directory needed to reveal it. With
   * `select: false` the directories open and the selection stays put.
   */
  reveal: (path: string, kind: 'file' | 'directory', options?: FileTreeRevealOptions) => void;
  /** Create a new file with optional initial content. */
  createFile: (path: string, content?: string) => Promise<void>;
  /** Create a new directory. */
  createDirectory: (path: string) => Promise<void>;
  /** Delete a file or directory. */
  deleteEntry: (path: string) => Promise<void>;
  /** Rename or move a file or directory, including a markdown companion folder. */
  renameEntry: (
    oldPath: string,
    newPath: string,
    kind?: 'file' | 'directory',
    options?: FileSystemEntryMoveOptions,
  ) => Promise<void>;
  /** Force refresh the tree. */
  refresh: () => Promise<void>;
  /** Retry one failed directory without treating it as a workspace-root failure. */
  retryDirectory: (path: string) => Promise<void>;
}

export function useFileTree(
  provider: FileSystemProvider | null,
  metadataRefreshKey?: string | number | null,
  metadataRefreshPath?: string | null,
): FileTreeState & FileTreeActions {
  const [entries, setEntries] = useState<FileSystemEntry[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [selectedKind, setSelectedKind] = useState<'file' | 'directory' | null>(null);
  const [loading, setLoading] = useState(false);
  const [rootIssue, setRootIssue] = useState<FileTreeReadIssue | null>(null);
  const [childIssues, setChildIssues] = useState<Map<string, FileTreeReadIssue>>(new Map());

  // Track child entries for expanded directories
  const [childEntries, setChildEntries] = useState<Map<string, FileSystemEntry[]>>(new Map());

  const providerRef = useRef(provider);
  providerRef.current = provider;
  const directoryRequestSequenceRef = useRef(0);
  const directoryRequestsRef = useRef<Map<string, number>>(new Map());
  const autoRetriesRef = useRef<Map<string, AutoRetryState>>(new Map());
  const autoRetryLoadRef = useRef<(directoryPath: string) => Promise<void>>(async () => undefined);

  const reportRootIssue = useCallback((caught: unknown) => {
    setRootIssue(readIssue(caught, ''));
  }, []);

  const cancelAutoRetry = useCallback((directoryPath: string) => {
    const state = autoRetriesRef.current.get(directoryPath);
    if (state?.timer) clearTimeout(state.timer);
    autoRetriesRef.current.delete(directoryPath);
  }, []);

  const cancelAllAutoRetries = useCallback(() => {
    for (const state of autoRetriesRef.current.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    autoRetriesRef.current.clear();
  }, []);

  /**
   * Schedule the next background re-read while a directory still needs one.
   * Only timer-driven reads advance the backoff, so watcher-driven reloads in
   * between cannot spend it; a healthy read or a manual retry resets the run.
   */
  const settleAutoRetry = useCallback(
    (directoryPath: string, needsRetry: boolean) => {
      if (!needsRetry) {
        cancelAutoRetry(directoryPath);
        return;
      }
      const current = autoRetriesRef.current.get(directoryPath);
      if (current?.timer) return;
      const attempts = current?.attempts ?? 0;
      const delay = AUTO_RETRY_DELAYS_MS[attempts];
      if (delay === undefined) return;
      const next: AutoRetryState = { attempts: attempts + 1, timer: null };
      next.timer = setTimeout(() => {
        next.timer = null;
        void autoRetryLoadRef.current(directoryPath);
      }, delay);
      autoRetriesRef.current.set(directoryPath, next);
    },
    [cancelAutoRetry],
  );

  const loadRoot = useCallback(
    async (showLoading = true) => {
      const sourceProvider = providerRef.current;
      if (!sourceProvider) {
        setEntries([]);
        setLoading(false);
        return;
      }
      const requestId = ++directoryRequestSequenceRef.current;
      directoryRequestsRef.current.set('', requestId);
      const isCurrent = () =>
        providerRef.current === sourceProvider &&
        directoryRequestsRef.current.get('') === requestId;
      if (showLoading) setLoading(true);
      try {
        const root = await readProviderDirectory(sourceProvider, '');
        if (!isCurrent()) return;
        setEntries((current) => reconcileEntries(current, root));
        setRootIssue(null);
        settleAutoRetry('', hasUnreadableFile(root));
      } catch (caught: unknown) {
        if (isCurrent()) {
          const issue = readIssue(caught, '');
          setRootIssue(issue);
          settleAutoRetry('', issue.retryable);
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [settleAutoRetry],
  );

  const loadChildren = useCallback(
    async (dirPath: string) => {
      const sourceProvider = providerRef.current;
      if (!sourceProvider) return;
      const canonical = normalisePath(dirPath);
      const requestId = ++directoryRequestSequenceRef.current;
      directoryRequestsRef.current.set(canonical, requestId);
      const isCurrent = () =>
        providerRef.current === sourceProvider &&
        directoryRequestsRef.current.get(canonical) === requestId;
      try {
        const children = await readProviderDirectory(sourceProvider, dirPath);
        if (!isCurrent()) return;
        setChildEntries((prev) => {
          const current = prev.get(canonical) ?? [];
          const reconciled = reconcileEntries(current, children);
          if (prev.has(canonical) && reconciled === current) return prev;
          const next = new Map(prev);
          next.set(canonical, reconciled);
          return next;
        });
        setChildIssues((prev) => {
          if (!prev.has(canonical)) return prev;
          const next = new Map(prev);
          next.delete(canonical);
          return next;
        });
        settleAutoRetry(canonical, hasUnreadableFile(children));
      } catch (caught: unknown) {
        if (!isCurrent()) return;
        const issue = readIssue(caught, dirPath);
        setChildIssues((prev) => {
          const next = new Map(prev);
          next.set(canonical, issue);
          return next;
        });
        settleAutoRetry(canonical, issue.retryable);
      }
    },
    [settleAutoRetry],
  );

  // Load root on provider change
  useEffect(() => {
    setEntries([]);
    setExpanded(new Set());
    setChildEntries(new Map());
    setChildIssues(new Map());
    setSelectedPath(null);
    setSelectedKind(null);
    setRootIssue(null);
    directoryRequestsRef.current.clear();
    cancelAllAutoRetries();
    void loadRoot();
    return cancelAllAutoRetries;
  }, [provider, loadRoot, cancelAllAutoRetries]);

  const toggleExpand = useCallback(
    (path: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (hasEquivalentPath(next, path)) {
          for (const candidate of equivalentPathKeys(path)) next.delete(candidate);
        } else {
          next.add(path);
          // Load children when expanding
          void loadChildren(path);
        }
        return next;
      });
    },
    [loadChildren],
  );

  const select = useCallback((path: string, kind: 'file' | 'directory') => {
    setSelectedPath(path);
    setSelectedKind(kind);
  }, []);

  const reveal = useCallback(
    (path: string, kind: 'file' | 'directory', options?: FileTreeRevealOptions) => {
      const ancestors = ancestorPaths(path);
      if (options?.select !== false) {
        setSelectedPath(path);
        setSelectedKind(kind);
      }
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const ancestor of ancestors) {
          if (!hasEquivalentPath(next, ancestor)) next.add(ancestor);
        }
        return next;
      });
      for (const ancestor of ancestors) {
        void loadChildren(ancestor);
      }
    },
    [loadChildren],
  );

  const refresh = useCallback(async () => {
    // Refreshes retain the last healthy tree while reads are in flight. The
    // blocking loading state is reserved for the initial provider load.
    await loadRoot(false);
    // Reload all expanded directories
    const expandedPaths = [...expanded];
    for (const dirPath of expandedPaths) {
      await loadChildren(dirPath);
    }
  }, [loadRoot, loadChildren, expanded]);

  const retryDirectory = useCallback(
    async (path: string) => {
      const canonical = normalisePath(path);
      // A manual retry starts a fresh background run should it fail too.
      cancelAutoRetry(canonical);
      if (canonical === '') await loadRoot();
      else await loadChildren(path);
    },
    [loadRoot, loadChildren, cancelAutoRetry],
  );

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const refreshDirectory = useCallback(
    async (directoryPath: string) => {
      if (directoryPath === '') await loadRoot(false);
      else await loadChildren(directoryPath);
    },
    [loadChildren, loadRoot],
  );
  autoRetryLoadRef.current = refreshDirectory;

  // IndexedDB and File System Access cannot watch their backing stores. The
  // shell advances this key after the active DocumentSession acknowledges a
  // save. Re-read only the active file's containing directory without entering
  // the root loading state; replacing the tree with "Loading..." after every
  // autosave made the otherwise-stable explorer visibly flicker. Watch-capable
  // providers get the same targeted update from their event stream.
  const previousMetadataRefreshKeyRef = useRef(metadataRefreshKey);
  useEffect(() => {
    if (Object.is(previousMetadataRefreshKeyRef.current, metadataRefreshKey)) return;
    previousMetadataRefreshKeyRef.current = metadataRefreshKey;
    if (!provider) return;
    if (getFileSystemProviderV2(provider)?.capabilities.watch) return;
    const directoryPath = metadataRefreshPath
      ? workspacePathDirname(parseWorkspacePath(metadataRefreshPath))
      : '';
    void refreshDirectory(directoryPath).catch(reportRootIssue);
  }, [metadataRefreshKey, metadataRefreshPath, provider, refreshDirectory, reportRootIssue]);

  // Keep the explorer synchronized with provider changes. Watch-capable
  // providers (including Electron's chokidar-backed provider) update in real
  // time. Calls are serialized and coalesced so event bursts cannot publish
  // directory reads out of order.
  useEffect(() => {
    if (!provider) return;
    const providerV2 = getFileSystemProviderV2(provider);
    if (!providerV2?.capabilities.watch) return;

    let disposed = false;
    let refreshing = false;
    let fullRefreshRequested = false;
    const directoriesToRefresh = new Set<string>();

    const drainRefreshes = () => {
      if (disposed) return;
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        try {
          while (!disposed && (fullRefreshRequested || directoriesToRefresh.size > 0)) {
            if (fullRefreshRequested) {
              fullRefreshRequested = false;
              directoriesToRefresh.clear();
              await refreshRef.current();
              continue;
            }
            const pending = [...directoriesToRefresh];
            directoriesToRefresh.clear();
            for (const directoryPath of pending) {
              await refreshDirectory(directoryPath);
            }
          }
        } catch (caught: unknown) {
          reportRootIssue(caught);
        } finally {
          refreshing = false;
          if (!disposed && (fullRefreshRequested || directoriesToRefresh.size > 0)) {
            drainRefreshes();
          }
        }
      })();
    };

    const requestRefresh = () => {
      if (disposed) return;
      fullRefreshRequested = true;
      directoriesToRefresh.clear();
      drainRefreshes();
    };

    const requestDirectoryRefresh = (path: string) => {
      if (disposed || fullRefreshRequested) return;
      directoriesToRefresh.add(workspacePathDirname(parseWorkspacePath(path)));
      drainRefreshes();
    };

    const subscription = providerV2.watch(
      (event) => {
        // Ordinary changes affect only their containing listings. In
        // particular, native atomic writes can surface as more than one watch
        // event; re-reading every expanded directory for each event made the
        // explorer flash even when the effective listings were unchanged.
        if (event.type !== 'overflow') {
          requestDirectoryRefresh(event.path);
          if (event.type === 'moved' && event.destinationPath !== null) {
            requestDirectoryRefresh(event.destinationPath);
          }
        } else {
          requestRefresh();
        }
      },
      {
        onError: (caught) => {
          if (disposed) return;
          reportRootIssue(caught);
          requestRefresh();
        },
      },
    );
    void subscription.ready.catch((caught: unknown) => {
      if (!disposed) reportRootIssue(caught);
    });
    return () => {
      disposed = true;
      void subscription.dispose();
    };
  }, [provider, refreshDirectory, reportRootIssue]);

  // File System Access and IndexedDB do not expose a dependable external
  // watcher. Refreshing on resume catches changes made while this surface was
  // in the background without continuously polling the filesystem.
  useEffect(() => {
    if (!provider) return;
    const providerV2 = getFileSystemProviderV2(provider);
    if (providerV2?.capabilities.watch) return;
    const refreshOnFocus = () => {
      void refreshRef.current().catch(reportRootIssue);
    };
    const refreshOnVisibility = () => {
      if (document.visibilityState === 'visible') refreshOnFocus();
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshOnVisibility);
    // Another tab, or a phone's native layer, reported that this storage
    // changed. Reports come in bursts, so list once they settle.
    let settle: ReturnType<typeof setTimeout> | null = null;
    let listedAt = Number.NEGATIVE_INFINITY;
    const stopHints = subscribeFileSystemChangeHints((hint) => {
      if (hint.providerId !== null && hint.providerId !== provider.id) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      // One listing is already on its way; it will see whatever this report is about.
      if (settle) return;
      const wait = Math.max(
        CHANGE_HINT_SETTLE_MS,
        listedAt + CHANGE_HINT_MIN_INTERVAL_MS - Date.now(),
      );
      settle = setTimeout(() => {
        settle = null;
        listedAt = Date.now();
        refreshOnFocus();
      }, wait);
    });
    return () => {
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshOnVisibility);
      stopHints();
      if (settle) clearTimeout(settle);
    };
  }, [provider, reportRootIssue]);

  const createFile = useCallback(
    async (path: string, content = '') => {
      if (!providerRef.current) return;
      const providerV2 = getFileSystemProviderV2(providerRef.current);
      if (providerV2) {
        await providerV2.writeFile(parseWorkspacePath(path), new TextEncoder().encode(content), {
          mode: 'create',
        });
      } else {
        // The v2 path above uses `mode: 'create'`, which refuses to clobber.
        // The legacy seam has no such mode, so enforce the same contract here
        // -- otherwise "create a new document" silently truncates whatever is
        // already at `path`. Unreachable with the first-party providers (they
        // all expose v2), but `FileSystemProvider` is a public interface and a
        // consumer's own provider would land here. Mirrors the same guard in
        // `provider-io.ts`'s legacy branch.
        if (await providerRef.current.exists(path)) {
          throw new FsError('already-exists', 'File already exists.', {
            operation: 'write',
            path,
          });
        }
        await providerRef.current.writeFile(path, content);
      }
      await refresh();
    },
    [refresh],
  );

  const createDirectory = useCallback(
    async (path: string) => {
      if (!providerRef.current) return;
      const providerV2 = getFileSystemProviderV2(providerRef.current);
      if (providerV2) {
        await providerV2.createDirectory(parseWorkspacePath(path), { mode: 'create' });
      } else {
        await providerRef.current.createDirectory(path);
      }
      await refresh();
    },
    [refresh],
  );

  const deleteEntry = useCallback(
    async (path: string) => {
      if (!providerRef.current) return;
      const providerV2 = getFileSystemProviderV2(providerRef.current);
      if (providerV2) {
        const canonical = parseWorkspacePath(path);
        const entry = await providerV2.stat(canonical);
        if (entry) {
          await providerV2.remove(canonical, {
            recursive: entry.kind === 'directory',
            missing: 'error',
            expectedVersion: entry.version,
          });
        }
      } else {
        await providerRef.current.delete(path);
      }
      // Versions of the document that were waiting for review go with it. Left
      // behind, they would be offered to the next document given this name.
      const copies = conflictCopyScope(path);
      if (copies) {
        try {
          if (await providerRef.current.exists(copies.directory)) {
            await providerRef.current.delete(copies.directory);
          }
        } catch {
          // The document is gone, which is what was asked; stray copies are harmless.
        }
      }
      if (selectedPath === path) {
        setSelectedPath(null);
        setSelectedKind(null);
      }
      await refresh();
    },
    [refresh, selectedPath],
  );

  const renameEntry = useCallback(
    async (
      oldPath: string,
      newPath: string,
      kind?: 'file' | 'directory',
      options?: FileSystemEntryMoveOptions,
    ) => {
      if (!providerRef.current) return;
      const oldNormalised = normalisePath(oldPath);
      const knownEntry = [...entries, ...childEntries.values()]
        .flat()
        .find((entry) => normalisePath(entry.path) === oldNormalised);
      const entryKind = kind ?? knownEntry?.kind ?? 'file';
      await moveFileSystemEntry(providerRef.current, oldPath, newPath, entryKind, options);

      if (selectedPath) {
        setSelectedPath(relocatePath(selectedPath, oldPath, newPath));
      }

      const nextExpanded = new Set(
        [...expanded].map((path) => relocatePath(path, oldPath, newPath)),
      );
      setExpanded(nextExpanded);
      setChildEntries(new Map());
      setChildIssues(new Map());
      cancelAllAutoRetries();
      await loadRoot();
      for (const dirPath of nextExpanded) {
        await loadChildren(dirPath);
      }
    },
    [selectedPath, entries, childEntries, expanded, loadRoot, loadChildren, cancelAllAutoRetries],
  );

  // Merge root entries with child entries for a flat tree representation
  // (consumers use `expanded` and `childEntries` to render recursively)

  return {
    entries,
    expanded,
    selectedPath,
    selectedKind,
    loading,
    error: rootIssue?.message ?? null,
    rootIssue,
    childIssues,
    childEntries,
    toggleExpand,
    select,
    reveal,
    createFile,
    createDirectory,
    deleteEntry,
    renameEntry,
    refresh,
    retryDirectory,
  };
}
