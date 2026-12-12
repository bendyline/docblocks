/**
 * FileExplorer — tree component rendering FileSystemProvider contents.
 *
 * Shows a file/folder tree with expand/collapse, selection, and a toolbar
 * for creating new files/folders.
 */

import {
  Fragment,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  fsErrorFromUnknown,
  isFileSystemMoveStateError,
  parseWorkspacePath,
  type FileSystemProvider,
  type FileSystemEntry,
  type FileSystemEntryMoveOptions,
} from '@bendyline/docblocks/filesystem';
import type { FolderKind, KindFolder } from '@bendyline/docblocks/folders';
import { useLatestCallback } from '../hooks/useLatestCallback.js';
import { useFileTree, type FileTreeReadIssue } from './useFileTree.js';
import { readIssueText } from './read-issue-text.js';
import {
  FileTreeNode,
  type FileTreeNodeAction,
  type FileTreeNodeBadge,
  type FileTreeNodeGitActions,
} from './FileTreeNode.js';
import {
  flattenVisibleRows,
  resolveActiveRow,
  treeKeyAction,
  TREE_NAV_KEYS,
} from './tree-keyboard.js';
import {
  ImportFilesIcon,
  NewFileIcon,
  NewFolderIcon,
  OpenFolderIcon,
  SearchIcon,
  SortByLastModifiedIcon,
  SortByNameIcon,
} from '../icons.js';
import { useGitContext } from '../Git/GitContext.js';
import { IMPORT_ACCEPT } from '../DocBlocksShell/import-file-types.js';
import { BADGE_GLYPHS, BADGE_LABELS, isFileDirty } from '../Git/git-status.js';
import { PinnedDocuments } from './PinnedDocuments.js';
import { displayFileName } from './file-names.js';
import { currentFileManagerName } from './file-manager-name.js';
import { useConflictCopyCounts } from './useConflictCopyCounts.js';
import { useWorkspaceVersionsToReview } from './useWorkspaceVersionsToReview.js';
import { describeVersionCount } from '../DocBlocksShell/document-versions.js';
import type { PinnedDocumentListItem } from '../DocBlocksShell/pinned-documents.js';
import { filterVisibleFileEntries } from './entry-visibility.js';
import { folderLooksEmpty, listedFolderContents, type FolderContents } from './folder-contents.js';
import { sortFileEntries, type FileExplorerSortMode } from './entry-sort.js';
import {
  createNewOutsideInDocument,
  type OutsideInRenderOptions,
} from '../DocBlocksShell/outside-in.js';
import { isSupportedImportFile } from '../DocBlocksShell/import-file-types.js';
import {
  newFileFormatHint,
  newFileHtmlOutput,
  newFileName,
  type NewFileFormat,
} from './new-file-formats.js';
import { NewFileFormatOptions } from './NewFileFormatOptions.js';
import { ExplorerToolbar, type ExplorerToolbarAction } from './ExplorerToolbar.js';

export type { FileExplorerSortMode } from './entry-sort.js';
export type { NewFileFormat } from './new-file-formats.js';

const INTERNAL_DRAG_TYPE = 'application/x-docblocks-entry';
/** Ties the new-item input to its error message for assistive tech. */
const NEW_ITEM_ERROR_ID = 'db-new-item-error';
const NEW_ITEM_HINT_ID = 'db-new-item-hint';
const NEW_ITEM_PLACE_ID = 'db-new-item-place';

export type FileTreeChange =
  | { type: 'create'; path: string; kind?: 'file' | 'directory' }
  | { type: 'delete'; path: string; kind: 'file' | 'directory' }
  | {
      type: 'move';
      oldPath: string;
      newPath: string;
      kind: 'file' | 'directory';
    };

export type FileTreeMutationHandler = (
  change: FileTreeChange,
  mutate: (options?: FileSystemEntryMoveOptions) => Promise<void>,
) => Promise<void>;

/** What a host can ask of a mounted explorer from outside the tree. */
export interface FileExplorerHandle {
  /**
   * Rename or move an entry exactly as the tree's own rename does: the
   * `onTreeMutation` / `onTreeChange` hooks run, the tree carries its
   * selection and expanded folders to the new path, and listings reload.
   * Rejects with the failure rather than showing it in the explorer, so a
   * caller outside the tree reports it where the user is looking.
   */
  renameEntry: (oldPath: string, newPath: string, kind: 'file' | 'directory') => Promise<void>;
  /**
   * Re-read the listings after something outside the tree created or removed
   * entries. A provider that reports changes itself needs no call.
   */
  refresh: () => Promise<void>;
}

export interface WorkspaceMoveDestination {
  id: string;
  name: string;
}

function normalisePath(path: string): string {
  return parseWorkspacePath(path);
}

function hasEquivalentPath(paths: ReadonlySet<string>, path: string): boolean {
  const canonical = normalisePath(path);
  return (
    paths.has(path) || paths.has(canonical) || (canonical !== '' && paths.has(`/${canonical}`))
  );
}

function getEquivalentPathValue<T>(values: ReadonlyMap<string, T>, path: string): T | undefined {
  const canonical = normalisePath(path);
  return values.get(path) ?? values.get(canonical) ?? values.get(`/${canonical}`);
}

function parentPath(path: string): string {
  const clean = normalisePath(path);
  const slash = clean.lastIndexOf('/');
  return slash < 0 ? '' : clean.slice(0, slash);
}

function pathInDirectory(entry: FileSystemEntry, directoryPath: string): string {
  const prefix = directoryPath.replace(/\/+$/, '');
  if (prefix) return `${prefix}/${entry.name}`;
  return entry.path.startsWith('/') ? `/${entry.name}` : entry.name;
}

function canMoveTo(entry: FileSystemEntry, directoryPath: string): boolean {
  const source = normalisePath(entry.path);
  const target = normalisePath(directoryPath);
  if (parentPath(source) === target) return false;
  if (entry.kind === 'directory' && (target === source || target.startsWith(`${source}/`))) {
    return false;
  }
  return true;
}

function isInternalDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(INTERNAL_DRAG_TYPE);
}

/**
 * Why a new item could not take its name, saying where the clash is. The
 * provider's own "Directory already exists." left people looking for it at
 * the top of the tree when the form had put it in a collapsed folder.
 */
function alreadyExistsMessage(path: string, kind: 'file' | 'directory'): string {
  const canonical = normalisePath(path);
  const name = canonical.slice(canonical.lastIndexOf('/') + 1);
  const shown = kind === 'file' ? displayFileName(name) : name;
  const folder = parentPath(canonical);
  return folder
    ? `“${shown}” already exists in ${folder}.`
    : `“${shown}” already exists at the top of this workspace.`;
}

/**
 * A way out of a read problem that the host knows and the tree does not, such
 * as asking the browser again for a folder's access.
 */
export interface FileTreeIssueAction {
  readonly label: string;
  /** Resolves `true` when the failed listing is worth reading again. */
  readonly run: () => Promise<boolean>;
}

export interface FileExplorerProps {
  /** The filesystem to display. */
  provider: FileSystemProvider | null;
  /**
   * Extra buttons beside a read problem's Retry, from the host (the shell
   * offers Allow access / Choose folder… for a browser folder workspace).
   */
  issueActions?: (issue: FileTreeReadIssue) => readonly FileTreeIssueAction[];
  /**
   * The host is still opening the workspace `provider` will become. Shows
   * the loading state instead of "No files yet" before anything was read.
   */
  loading?: boolean;
  /** Changes after a non-watch provider has durably updated file metadata. */
  metadataRefreshKey?: string | number | null;
  /** Active document to select and reveal by expanding all ancestor folders. */
  activeFilePath?: string | null;
  /**
   * How many other versions of the active document wait for review, when the
   * host is tracking that live. Takes over from the explorer's own count for
   * that one row, which only updates when the folder listing does.
   */
  activeFileVersionCount?: number | null;
  /** Presentation order for files within each directory. */
  sortMode?: FileExplorerSortMode;
  /** Files left out of the tree (workspace paths, any case), e.g. generated catalog outputs. */
  hiddenPaths?: readonly string[];
  /** The workspace's kind folders: each wears its kind's glyph instead of a plain folder's. */
  kindFolders?: readonly KindFolder[];
  /**
   * What the host knows about a folder's contents beyond the tree's own
   * listings (the shell asks its workspace index). Folders found empty draw no
   * disclosure chevron; see `folder-contents.ts` for how the sources combine.
   */
  folderContents?: (path: string) => FolderContents;
  /** Called when a file ordering toolbar button is selected. */
  onSortModeChange?: (mode: FileExplorerSortMode) => void;
  /** Active workspace identity, used to decorate a selected cross-workspace pin. */
  activeWorkspaceId?: string | null;
  /** Active workspace's name, shown as the tree's heading; "Files" without one. */
  workspaceName?: string | null;
  /**
   * Controls that lead the toolbar in place of the workspace-name heading:
   * the shell puts its workspace picker and workspace settings button here, so
   * pinned documents stay above them and the file actions share their row.
   */
  toolbarStart?: ReactNode;
  /** Documents pinned across every workspace, shown above the active file tree. */
  pinnedDocuments?: readonly PinnedDocumentListItem[];
  /** Canonical paths pinned inside the active workspace. */
  pinnedPaths?: readonly string[];
  /** Opens a pinned document, switching workspace when necessary. */
  onPinnedDocumentSelect?: (document: PinnedDocumentListItem) => void;
  /** Removes a document from the global pinned list. */
  onPinnedDocumentUnpin?: (document: PinnedDocumentListItem) => void | Promise<void>;
  /** Renames a pinned document without requiring its workspace to be active. */
  onPinnedDocumentRename?: (document: PinnedDocumentListItem) => void | Promise<void>;
  /** Deletes a pinned document without requiring its workspace to be active. */
  onPinnedDocumentDelete?: (document: PinnedDocumentListItem) => void | Promise<void>;
  /** Pins or unpins a file in the active workspace. */
  onTogglePin?: (path: string) => void | Promise<void>;
  /** Called when any entry is selected (file or directory). */
  onSelect?: (path: string, kind: 'file' | 'directory') => void;
  /** Opens the active native workspace root in the platform file manager. */
  onOpenWorkspaceFolder?: () => void;
  /** Host-owned context actions for an entry. */
  actionsForEntry?: (entry: FileSystemEntry) => readonly FileTreeNodeAction[];
  /**
   * Wraps destructive tree mutations so the active document session can
   * flush, cancel, or retarget itself before storage changes.
   */
  onTreeMutation?: FileTreeMutationHandler;
  /** Called after any mutation, with move details when paths change. */
  onTreeChange?: (change?: FileTreeChange) => void;
  /** Called with every external file dropped onto the explorer. */
  onImportFiles?: (files: File[]) => void;
  /**
   * Ask the user to confirm an irreversible delete. Resolve `false` to abort.
   * Hosts with their own dialog pass it here; otherwise the tree falls back to
   * a native prompt rather than deleting unasked.
   */
  recoverable?: boolean;
  /** Shared snapshots expose only navigation until the reader saves a copy. */
  readOnly?: boolean;
  confirmDelete?: (message: string) => boolean | Promise<boolean>;
  /** Persisted workspaces that can receive the current transient workspace. */
  moveDestinations?: readonly WorkspaceMoveDestination[];
  /** When provided, shows the transient-workspace move action above the tree. */
  onMoveToWorkspace?: (workspaceId: string) => Promise<void>;
  /** Rendering context (e.g. the workspace default theme) for new rendered documents. */
  outsideInRender?: OutsideInRenderOptions;
  /** The type the New File form preselects. Defaults to Markdown. */
  defaultNewFileFormat?: NewFileFormat;
  /** Called with the type of each file the New File form creates. */
  onNewFileFormatUsed?: (format: NewFileFormat) => void;
  /**
   * Creates the file the New File form names and opens it, ready to type
   * into. When given, the form hands file creation to it instead of writing
   * the file and selecting it: the host's own path puts the caret in the new
   * document and keeps what is typed while it opens, which a selected file
   * never did. The host also records the format and refreshes the tree, so
   * `onNewFileFormatUsed` and `onTreeChange` are not called for it. Rejects
   * with the message the form shows when the file cannot be created.
   */
  onCreateDocument?: (path: string, format: NewFileFormat) => Promise<void>;
  /**
   * New File asks the host to create a document instead of opening the
   * inline name form: the shell shows its New document gallery. Called with
   * the selected folder, or `''` for the workspace's top level.
   */
  onRequestNewDocument?: (folder: string) => void;
  /** Shows a Search button that switches the sidebar to workspace search. */
  onShowSearch?: () => void;
  /** Tooltip shortcut for the Search button, e.g. `Ctrl+Shift+F`. */
  searchShortcutLabel?: string;
  /** Optional className for the root element. */
  className?: string;
}

export const FileExplorer = forwardRef<FileExplorerHandle, FileExplorerProps>(function FileExplorer(
  {
    provider,
    issueActions,
    loading = false,
    metadataRefreshKey,
    activeFilePath,
    activeFileVersionCount = null,
    sortMode,
    hiddenPaths,
    kindFolders,
    folderContents,
    onSortModeChange,
    activeWorkspaceId,
    workspaceName,
    toolbarStart,
    pinnedDocuments = [],
    pinnedPaths = [],
    onPinnedDocumentSelect,
    onPinnedDocumentUnpin,
    onPinnedDocumentRename,
    onPinnedDocumentDelete,
    onTogglePin,
    onSelect,
    onOpenWorkspaceFolder,
    actionsForEntry,
    onTreeMutation,
    onTreeChange,
    onImportFiles,
    confirmDelete,
    recoverable = false,
    readOnly = false,
    moveDestinations = [],
    onMoveToWorkspace,
    outsideInRender,
    defaultNewFileFormat = 'markdown',
    onNewFileFormatUsed,
    onCreateDocument,
    onRequestNewDocument,
    onShowSearch,
    searchShortcutLabel,
    className,
  }: FileExplorerProps,
  ref,
) {
  const tree = useFileTree(provider, metadataRefreshKey, activeFilePath);
  const { childEntries, childIssues } = tree;
  // The host's ways out of a read problem. One at a time: each may ask the
  // browser or open a picker, and the listing is read again only after.
  const [issueActionPending, setIssueActionPending] = useState(false);
  // Every callback here is made with useLatestCallback, not useCallback: this
  // component has enough of them to keep every render it has had (see the hook).
  const renderIssueActions = useLatestCallback(
    (issue: FileTreeReadIssue): ReactNode =>
      (issueActions?.(issue) ?? []).map((action) => (
        <Fragment key={action.label}>
          {' '}
          <button
            type="button"
            className="db-tree-error-retry"
            disabled={issueActionPending}
            onClick={() => {
              setIssueActionPending(true);
              void action
                .run()
                .then((retry) => (retry ? tree.retryDirectory(issue.directoryPath) : undefined))
                .catch(() => undefined)
                .finally(() => setIssueActionPending(false));
            }}
          >
            {action.label}
          </button>
        </Fragment>
      )),
    [issueActionPending, issueActions, tree],
  );
  const { reveal } = tree;
  // Null on surfaces without git (site, tests) — everything degrades.
  const git = useGitContext();
  const pinnedPathSet = useMemo(
    () => new Set(pinnedPaths.map((path) => normalisePath(path))),
    [pinnedPaths],
  );

  const [newItemName, setNewItemName] = useState('');
  const [newFileFormat, setNewFileFormat] = useState<NewFileFormat>(defaultNewFileFormat);
  const [uncontrolledSortMode, setUncontrolledSortMode] = useState<FileExplorerSortMode>('name');
  const selectedSortMode = sortMode ?? uncontrolledSortMode;
  const selectSortMode = useLatestCallback(
    (mode: FileExplorerSortMode) => {
      if (sortMode === undefined) setUncontrolledSortMode(mode);
      onSortModeChange?.(mode);
    },
    [onSortModeChange, sortMode],
  );
  const [newItemType, setNewItemType] = useState<'file' | 'directory' | null>(null);
  const [newItemCreationPending, setNewItemCreationPending] = useState(false);
  const newItemCreationPendingRef = useRef(false);
  /** Failure from the new-file/new-folder form — surfaced beside its input. */
  const [newItemError, setNewItemError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [draggedEntry, setDraggedEntry] = useState<FileSystemEntry | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [movePanelOpen, setMovePanelOpen] = useState(false);
  const [moveDestinationId, setMoveDestinationId] = useState(moveDestinations[0]?.id ?? '');
  const [movingToWorkspace, setMovingToWorkspace] = useState(false);
  const [moveWorkspaceError, setMoveWorkspaceError] = useState<string | null>(null);
  const dragCounter = useRef(0);
  /** Row holding the tree's single tab stop; null until one is resolved. */
  const [activePath, setActivePath] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (moveDestinations.some((destination) => destination.id === moveDestinationId)) return;
    setMoveDestinationId(moveDestinations[0]?.id ?? '');
  }, [moveDestinationId, moveDestinations]);

  useEffect(() => {
    if (activeFilePath) reveal(activeFilePath, 'file');
  }, [activeFilePath, provider, reveal]);

  const hasSupported = useLatestCallback((dt: DataTransfer): boolean => {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      // During dragover the file may not be available, so accept broadly and
      // let the importer produce the definitive result on drop.
      if (!file) return true;
      if (isSupportedImportFile(file)) return true;
    }
    return Array.from(dt.files).some(isSupportedImportFile);
  }, []);

  const handleDragEnter = useLatestCallback(
    (e: React.DragEvent) => {
      if (isInternalDrag(e.dataTransfer)) return;
      e.preventDefault();
      dragCounter.current += 1;
      if (hasSupported(e.dataTransfer)) setDragOver(true);
    },
    [hasSupported, dragCounter],
  );

  const handleDragOver = useLatestCallback((e: React.DragEvent) => {
    if (isInternalDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useLatestCallback(
    (e: React.DragEvent) => {
      if (isInternalDrag(e.dataTransfer)) return;
      e.preventDefault();
      dragCounter.current -= 1;
      if (dragCounter.current <= 0) {
        dragCounter.current = 0;
        setDragOver(false);
      }
    },
    [dragCounter],
  );

  // The visible way in for files the drop target also accepts. Dropping onto
  // the file list was the only one, and nothing on screen said so.
  const importInputRef = useRef<HTMLInputElement>(null);
  const handleImportPicked = useLatestCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.currentTarget.files ?? []);
      // Clear it so choosing the same file again still fires change.
      event.currentTarget.value = '';
      if (files.length > 0) onImportFiles?.(files);
    },
    [onImportFiles],
  );

  const handleDrop = useLatestCallback(
    (e: React.DragEvent) => {
      if (isInternalDrag(e.dataTransfer)) return;
      e.preventDefault();
      dragCounter.current = 0;
      setDragOver(false);
      // Forward the complete drop. The importer owns the policy and reports
      // rejected files; filtering here used to make an unsupported drop look
      // exactly like no drop at all.
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) onImportFiles?.(files);
    },
    [onImportFiles],
  );

  const handleSelect = useLatestCallback(
    (path: string) => {
      // Determine kind from entries (root + children)
      const findKind = (p: string): 'file' | 'directory' => {
        for (const e of tree.entries) {
          if (e.path === p) return e.kind;
        }
        for (const children of childEntries.values()) {
          for (const e of children) {
            if (e.path === p) return e.kind;
          }
        }
        return 'file';
      };
      const kind = findKind(path);
      tree.select(path, kind);
      onSelect?.(path, kind);
    },
    [tree, onSelect, childEntries],
  );

  /**
   * Where the new-item form puts what it creates: the selected folder, or the
   * top of the workspace. A folder stays selected after it is collapsed, so
   * the form says which (`NEW_ITEM_PLACE_ID`) rather than leave it implied.
   */
  const newItemFolder =
    tree.selectedKind === 'directory' && tree.selectedPath ? tree.selectedPath : '';

  const handleNewItemSubmit = useLatestCallback(async () => {
    if (newItemCreationPendingRef.current) return;
    if (!newItemName.trim()) {
      setNewItemType(null);
      setNewItemError(null);
      return;
    }
    const name = newItemName.trim();
    const itemType = newItemType;
    const prefix = newItemFolder ? `${newItemFolder}/` : '';
    let createdPath = `${prefix}${name}`;
    setNewItemError(null);
    newItemCreationPendingRef.current = true;
    setNewItemCreationPending(true);
    try {
      if (itemType === 'file') {
        const filename = newFileName(name, newFileFormat);
        if (!filename) {
          setNewItemError('Enter a file name before the extension.');
          return;
        }
        createdPath = `${prefix}${filename}`;
        if (onCreateDocument) {
          // Focus left in the name box would claim the next keys: the host
          // holds keys for the new document only while no form field has focus.
          const active = document.activeElement;
          if (active instanceof HTMLElement && active.closest('.db-new-item')) active.blur();
          await onCreateDocument(createdPath, newFileFormat);
          setNewItemName('');
          setNewItemType(null);
          return;
        }
        if (newFileFormat === 'markdown') {
          await tree.createFile(createdPath, '');
        } else {
          if (!provider) throw new Error('Open a workspace before creating a document.');
          await createNewOutsideInDocument(
            provider,
            createdPath,
            newFileHtmlOutput(newFileFormat),
            outsideInRender,
          );
          await tree.refresh();
        }
        onNewFileFormatUsed?.(newFileFormat);
        handleSelect(createdPath);
      } else if (itemType === 'directory') {
        await tree.createDirectory(createdPath);
        // Show it where it landed: inside a collapsed folder it was out of
        // sight, and New Folder looked as if it had done nothing.
        reveal(createdPath, 'directory');
      }
    } catch (error: unknown) {
      // `createFile`/`createDirectory` use mode:'create', which rejects
      // with already-exists on a duplicate name. The form used to swallow
      // this and sit there looking idle. Keep the typed name so the user
      // can correct it rather than retype from scratch.
      if (itemType && fsErrorFromUnknown(error).code === 'already-exists') {
        setNewItemError(alreadyExistsMessage(createdPath, itemType));
        // Open the folders down to the one already there. The selection
        // stays, so a corrected name is still created in the same folder.
        reveal(createdPath, itemType, { select: false });
        return;
      }
      setNewItemError(error instanceof Error ? error.message : 'Unable to create this item.');
      return;
    } finally {
      newItemCreationPendingRef.current = false;
      setNewItemCreationPending(false);
    }
    setNewItemName('');
    setNewItemType(null);
    onTreeChange?.({ type: 'create', path: createdPath });
  }, [
    newFileFormat,
    newItemFolder,
    newItemName,
    newItemType,
    reveal,
    onCreateDocument,
    onNewFileFormatUsed,
    onTreeChange,
    outsideInRender,
    provider,
    tree,
    handleSelect,
  ]);

  const handleMoveToWorkspace = useLatestCallback(async () => {
    if (!onMoveToWorkspace || !moveDestinationId || movingToWorkspace) return;
    setMovingToWorkspace(true);
    setMoveWorkspaceError(null);
    try {
      await onMoveToWorkspace(moveDestinationId);
    } catch (error: unknown) {
      setMoveWorkspaceError(
        error instanceof Error ? error.message : 'The temporary document could not be copied.',
      );
    } finally {
      setMovingToWorkspace(false);
    }
  }, [moveDestinationId, movingToWorkspace, onMoveToWorkspace]);

  const runTreeMutation = useLatestCallback(
    async (
      change: FileTreeChange,
      mutate: (options?: FileSystemEntryMoveOptions) => Promise<void>,
    ) => {
      if (onTreeMutation) await onTreeMutation(change, mutate);
      else await mutate();
      onTreeChange?.(change);
    },
    [onTreeMutation, onTreeChange],
  );

  const handleDelete = useLatestCallback(
    async (path: string, kind: 'file' | 'directory') => {
      const change: FileTreeChange = { type: 'delete', path, kind };
      await runTreeMutation(change, () => tree.deleteEntry(path));
    },
    [tree, runTreeMutation],
  );

  const renameEntry = useLatestCallback(
    async (oldPath: string, newPath: string, kind: 'file' | 'directory') => {
      const change: FileTreeChange = { type: 'move', oldPath, newPath, kind };
      try {
        await runTreeMutation(change, (options) =>
          tree.renameEntry(oldPath, newPath, kind, options),
        );
      } catch (error: unknown) {
        await tree.refresh();
        if (isFileSystemMoveStateError(error) && error.documentLocation === 'destination') {
          onTreeChange?.(change);
        }
        throw error;
      }
    },
    [tree, runTreeMutation, onTreeChange],
  );

  const handleRename = useLatestCallback(
    async (oldPath: string, newPath: string, kind: 'file' | 'directory') => {
      setMoveError(null);
      try {
        await renameEntry(oldPath, newPath, kind);
      } catch (error: unknown) {
        setMoveError(error instanceof Error ? error.message : 'Unable to move this entry.');
      }
    },
    [renameEntry],
  );

  const refreshTree = tree.refresh;
  useImperativeHandle(ref, () => ({ renameEntry, refresh: refreshTree }), [
    renameEntry,
    refreshTree,
  ]);

  const handleMove = useLatestCallback(
    async (entry: FileSystemEntry, directoryPath: string) => {
      if (!canMoveTo(entry, directoryPath)) return;
      const newPath = pathInDirectory(entry, directoryPath);
      await handleRename(entry.path, newPath, entry.kind);
      if (directoryPath && !tree.expanded.has(directoryPath)) {
        tree.toggleExpand(directoryPath);
      }
    },
    [handleRename, tree],
  );

  const handleInternalDragStart = useLatestCallback(
    (e: React.DragEvent, entry: FileSystemEntry) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(INTERNAL_DRAG_TYPE, entry.path);
      e.dataTransfer.setData('text/plain', entry.path);
      setDraggedEntry(entry);
      setMoveError(null);
    },
    [],
  );

  const handleInternalDragEnd = useLatestCallback(() => {
    setDraggedEntry(null);
    setDropTarget(null);
  }, []);

  const handleEntryDragOver = useLatestCallback(
    (e: React.DragEvent, entry: FileSystemEntry) => {
      if (!isInternalDrag(e.dataTransfer)) return;
      e.stopPropagation();
      const canDrop =
        entry.kind === 'directory' && draggedEntry && canMoveTo(draggedEntry, entry.path);
      e.dataTransfer.dropEffect = canDrop ? 'move' : 'none';
      if (canDrop) {
        e.preventDefault();
        setDropTarget(entry.path);
      } else {
        setDropTarget(null);
      }
    },
    [draggedEntry],
  );

  const handleEntryDrop = useLatestCallback(
    (e: React.DragEvent, entry: FileSystemEntry) => {
      if (!isInternalDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      if (entry.kind === 'directory' && draggedEntry) {
        void handleMove(draggedEntry, entry.path);
      }
    },
    [draggedEntry, handleMove],
  );

  const handleRootDragOver = useLatestCallback(
    (e: React.DragEvent) => {
      if (!isInternalDrag(e.dataTransfer) || !draggedEntry) return;
      e.preventDefault();
      e.stopPropagation();
      const canDrop = canMoveTo(draggedEntry, '');
      e.dataTransfer.dropEffect = canDrop ? 'move' : 'none';
      setDropTarget(canDrop ? '' : null);
    },
    [draggedEntry],
  );

  const handleRootDrop = useLatestCallback(
    (e: React.DragEvent) => {
      if (!isInternalDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      if (draggedEntry) void handleMove(draggedEntry, '');
    },
    [draggedEntry, handleMove],
  );

  // Documents with other versions set aside in their sidecar, waiting for review.
  const listings = useMemo(
    () => [tree.entries, ...childEntries.values()],
    [tree.entries, childEntries],
  );
  const versionCounts = useConflictCopyCounts(provider, listings);
  const versionsWaiting = useLatestCallback(
    (entry: FileSystemEntry): number => {
      if (entry.kind !== 'file') return 0;
      const path = normalisePath(entry.path);
      if (
        activeFileVersionCount !== null &&
        activeFilePath &&
        normalisePath(activeFilePath) === path
      ) {
        return activeFileVersionCount;
      }
      return versionCounts.get(path.replace(/^\/+/, '')) ?? 0;
    },
    [activeFilePath, activeFileVersionCount, versionCounts],
  );

  // The same, for the whole workspace: documents in folders nobody has opened.
  const versionsSignature = useMemo(
    () => [...versionCounts].map(([path, count]) => `${path}:${count}`).join('|'),
    [versionCounts],
  );
  const workspaceVersions = useWorkspaceVersionsToReview(
    provider,
    `${versionsSignature}#${activeFileVersionCount ?? ''}`,
  );
  // The open document announces its own; this is for the ones out of sight.
  const versionsElsewhere = useMemo(() => {
    const active = activeFilePath ? normalisePath(activeFilePath) : null;
    return workspaceVersions.filter((item) => item.path !== active);
  }, [activeFilePath, workspaceVersions]);
  const openNextToReview = useLatestCallback(() => {
    const next = versionsElsewhere[0];
    if (!next) return;
    // Match the slash style of the paths this tree already holds.
    const rooted = tree.entries.some((entry) => entry.path.startsWith('/'));
    const path = rooted ? `/${next.path}` : next.path;
    reveal(path, 'file');
    onSelect?.(path, 'file');
  }, [onSelect, reveal, tree.entries, versionsElsewhere]);

  const badgeFor = useLatestCallback(
    (entry: FileSystemEntry): FileTreeNodeBadge | undefined => {
      // Unreviewed versions outrank a git status: they hold text nobody has seen merged.
      const waiting = versionsWaiting(entry);
      if (waiting > 0) {
        return {
          kind: 'versions',
          glyph: waiting > 9 ? '9+' : String(waiting),
          label: describeVersionCount(waiting),
        };
      }
      if (!git?.repo) return undefined;
      const key = entry.path.startsWith('/') ? entry.path : `/${entry.path}`;
      const kind = git.badges.get(key);
      if (!kind) return undefined;
      return { kind, glyph: BADGE_GLYPHS[kind], label: BADGE_LABELS[kind] };
    },
    [git, versionsWaiting],
  );

  const gitActionsFor = useLatestCallback(
    (entry: FileSystemEntry): FileTreeNodeGitActions | undefined => {
      if (!git?.repo || entry.kind !== 'file') return undefined;
      const path = entry.path.startsWith('/') ? entry.path : `/${entry.path}`;
      return {
        viewChanges: isFileDirty(git.status, path)
          ? () => git.openDialog({ kind: 'diff', path })
          : undefined,
        fileHistory: () => git.openDialog({ kind: 'history', path }),
        openOnRemote: git.remoteWeb ? () => git.openOnRemote(path) : undefined,
      };
    },
    [git],
  );

  /** Kind by canonical folder path; kind folder paths are already canonical. */
  const folderKinds = useMemo(
    () =>
      new Map<string, FolderKind>(
        (kindFolders ?? []).map((folder) => [folder.path, folder.settings.kind]),
      ),
    [kindFolders],
  );

  const orderedVisibleEntries = useLatestCallback(
    (entries: readonly FileSystemEntry[]) =>
      sortFileEntries(filterVisibleFileEntries(entries, hiddenPaths), selectedSortMode),
    [hiddenPaths, selectedSortMode],
  );

  /** A folder the tree's listing or the host knows to be empty, and neither has seen anything in. */
  const isEmptyFolder = useLatestCallback(
    (dirPath: string) => {
      const listing = getEquivalentPathValue(childEntries, dirPath);
      return folderLooksEmpty(
        listedFolderContents(
          listing === undefined ? undefined : filterVisibleFileEntries(listing, hiddenPaths),
        ),
        folderContents?.(dirPath) ?? 'unknown',
      );
    },
    [childEntries, hiddenPaths, folderContents],
  );

  // The same walk renderEntries performs, as data — so arrow keys move
  // through exactly the rows on screen, in the order they appear.
  const visibleRows = useMemo(
    () =>
      flattenVisibleRows({
        roots: orderedVisibleEntries(tree.entries),
        childrenOf: (dirPath) =>
          orderedVisibleEntries(getEquivalentPathValue(childEntries, dirPath) ?? []),
        isExpanded: (dirPath) => hasEquivalentPath(tree.expanded, dirPath),
        isVisible: () => true,
        isEmpty: isEmptyFolder,
      }),
    [tree.entries, tree.expanded, childEntries, orderedVisibleEntries, isEmptyFolder],
  );

  // `selectedPath` can be slash-prefixed (reveal() takes the caller's form)
  // while entry paths are not, so match it with the explorer's own
  // equivalence rules and hand tree-keyboard an exact row path.
  const selectedRowPath = useMemo(() => {
    if (!tree.selectedPath) return null;
    const target = normalisePath(tree.selectedPath);
    return visibleRows.find((row) => normalisePath(row.path) === target)?.path ?? null;
  }, [visibleRows, tree.selectedPath]);

  // Resolved rather than stored: rows come and go (loads, deletes,
  // collapses), and the tree must never be left without a tab stop.
  const activeRowPath = resolveActiveRow(visibleRows, activePath, selectedRowPath);

  /** Move DOM focus to a row. It already exists, so this is safe to call
      synchronously from the keydown that decided to move. */
  const focusRow = useLatestCallback((path: string) => {
    const rows = treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]');
    for (const row of rows ?? []) {
      if (row.dataset.path === path) {
        row.focus();
        return;
      }
    }
  }, []);

  const handleTreeKeyDown = useLatestCallback(
    (e: React.KeyboardEvent) => {
      // React portals bubble through the component tree, so the row menu's
      // keys would arrive here too. Only real rows navigate.
      const target = e.target as HTMLElement;
      if (!target.classList?.contains('db-tree-row')) return;
      if (!TREE_NAV_KEYS.has(e.key)) return;

      const action = treeKeyAction(visibleRows, activeRowPath, e.key);
      if (action.type === 'none') {
        // Still ours: Arrow keys must not scroll the pane out from under
        // the user just because the move was a no-op at an edge.
        e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      switch (action.type) {
        case 'focus':
          setActivePath(action.path);
          focusRow(action.path);
          break;
        case 'expand':
        case 'collapse':
          tree.toggleExpand(action.path);
          break;
      }
    },
    [visibleRows, activeRowPath, focusRow, tree],
  );

  const renderEntries = useLatestCallback(
    (entries: readonly FileSystemEntry[], depth: number): React.ReactNode => {
      const visible = orderedVisibleEntries(entries);
      return visible.map((entry, index) => {
        const childIssue =
          entry.kind === 'directory' ? getEquivalentPathValue(childIssues, entry.path) : undefined;
        return (
          <FileTreeNode
            key={entry.path}
            entry={entry}
            depth={depth}
            focusable={entry.path === activeRowPath}
            posInSet={index + 1}
            setSize={visible.length}
            onRowFocus={setActivePath}
            expanded={hasEquivalentPath(tree.expanded, entry.path)}
            selected={
              tree.selectedPath !== null &&
              normalisePath(tree.selectedPath) === normalisePath(entry.path)
            }
            folderKind={
              entry.kind === 'directory' ? folderKinds.get(normalisePath(entry.path)) : undefined
            }
            empty={entry.kind === 'directory' && isEmptyFolder(entry.path)}
            badge={badgeFor(entry)}
            recoverable={recoverable}
            readOnly={readOnly}
            deleteWarning={
              versionsWaiting(entry) > 0
                ? `Its ${describeVersionCount(versionsWaiting(entry))} will be deleted too.`
                : undefined
            }
            gitActions={gitActionsFor(entry)}
            actions={actionsForEntry?.(entry)}
            onToggle={tree.toggleExpand}
            onSelect={handleSelect}
            confirmDelete={confirmDelete}
            onDelete={handleDelete}
            onRename={handleRename}
            pinned={entry.kind === 'file' && pinnedPathSet.has(normalisePath(entry.path))}
            onTogglePin={entry.kind === 'file' ? onTogglePin : undefined}
            draggable
            dragging={draggedEntry?.path === entry.path}
            dropTarget={dropTarget === entry.path}
            onDragStart={handleInternalDragStart}
            onDragEnd={handleInternalDragEnd}
            onDragOverEntry={handleEntryDragOver}
            onDropEntry={handleEntryDrop}
            renderChildren={(dirPath: string) => {
              const children = getEquivalentPathValue(childEntries, dirPath) ?? [];
              return renderEntries(children, depth + 1);
            }}
            childError={
              childIssue ? (
                <div
                  className="db-tree-error db-tree-error--child"
                  role="alert"
                  data-directory-path={childIssue.directoryPath}
                >
                  <span>{readIssueText(childIssue)}</span>{' '}
                  <button
                    type="button"
                    className="db-tree-error-retry"
                    onClick={() => void tree.retryDirectory(childIssue.directoryPath)}
                  >
                    Retry folder
                  </button>
                  {renderIssueActions(childIssue)}
                </div>
              ) : undefined
            }
          />
        );
      });
    },
    [
      tree,
      handleSelect,
      confirmDelete,
      recoverable,
      readOnly,
      handleDelete,
      handleRename,
      childEntries,
      childIssues,
      folderKinds,
      isEmptyFolder,
      badgeFor,
      versionsWaiting,
      gitActionsFor,
      actionsForEntry,
      draggedEntry,
      dropTarget,
      handleInternalDragStart,
      handleInternalDragEnd,
      handleEntryDragOver,
      handleEntryDrop,
      activeRowPath,
      pinnedPathSet,
      onTogglePin,
      orderedVisibleEntries,
      renderIssueActions,
    ],
  );

  // In row order. When the sidebar is too narrow for all of them, they fold
  // into the toolbar's More menu lowest `foldOrder` first: Import, then
  // opening the folder, Search, New Folder, and New File last.
  const toolbarActions: ExplorerToolbarAction[] = [];
  if (onShowSearch) {
    toolbarActions.push({
      id: 'search',
      label: 'Search workspace',
      title: searchShortcutLabel ? `Search (${searchShortcutLabel})` : 'Search',
      icon: <SearchIcon />,
      onSelect: () => onShowSearch(),
      foldOrder: 3,
    });
  }
  if (onOpenWorkspaceFolder) {
    toolbarActions.push({
      id: 'open-folder',
      label: `Open this folder in ${currentFileManagerName()}`,
      icon: <OpenFolderIcon />,
      onSelect: () => onOpenWorkspaceFolder(),
      foldOrder: 2,
    });
  }
  if (!readOnly)
    toolbarActions.push(
      {
        id: 'new-folder',
        label: 'New Folder',
        icon: <NewFolderIcon />,
        disabled: newItemCreationPending,
        onSelect: () => {
          setNewItemError(null);
          setNewItemType('directory');
        },
        foldOrder: 4,
      },
      {
        id: 'new-file',
        label: 'New File',
        icon: <NewFileIcon />,
        disabled: newItemCreationPending,
        onSelect: () => {
          if (onRequestNewDocument) {
            onRequestNewDocument(
              tree.selectedKind === 'directory' && tree.selectedPath ? tree.selectedPath : '',
            );
            return;
          }
          setNewItemError(null);
          setNewFileFormat(defaultNewFileFormat);
          setNewItemType('file');
        },
        foldOrder: 5,
      },
    );
  if (onImportFiles) {
    toolbarActions.push({
      id: 'import',
      label: 'Import files',
      title: 'Import files (or drop them on the file list)',
      menuLabel: 'Import files…',
      icon: <ImportFilesIcon />,
      onSelect: () => importInputRef.current?.click(),
      foldOrder: 1,
    });
  }

  return (
    <div
      className={`db-file-explorer ${dragOver ? 'db-file-explorer--drop-active' : ''} ${className ?? ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {onPinnedDocumentSelect && (
        <PinnedDocuments
          documents={pinnedDocuments}
          activeWorkspaceId={activeWorkspaceId}
          activeFilePath={activeFilePath}
          onSelect={onPinnedDocumentSelect}
          onUnpin={onPinnedDocumentUnpin}
          onRename={onPinnedDocumentRename}
          onDelete={onPinnedDocumentDelete}
        />
      )}

      {/* Toolbar */}
      <ExplorerToolbar
        className={`db-explorer-toolbar${toolbarStart ? ' db-explorer-toolbar--workspace' : ''}`}
        start={
          toolbarStart ? (
            // The host's workspace picker names the workspace itself.
            <div className="db-explorer-workspace-controls">{toolbarStart}</div>
          ) : (
            // A long name is cut short; the tooltip carries all of it. In a
            // narrow sidebar it is hidden outright, leaving the actions the room.
            <span
              className="db-explorer-title db-explorer-workspace-name"
              title={workspaceName || undefined}
            >
              {workspaceName || 'Files'}
            </span>
          )
        }
        fixed={
          <>
            <div className="db-explorer-sort-actions" role="group" aria-label="File sorting">
              <button
                type="button"
                className="db-explorer-btn"
                onClick={() => selectSortMode('name')}
                title="Sort by name"
                aria-label="Sort by name"
                aria-pressed={selectedSortMode === 'name'}
              >
                <SortByNameIcon />
              </button>
              <button
                type="button"
                className="db-explorer-btn"
                onClick={() => selectSortMode('last-modified')}
                title="Sort by last modified"
                aria-label="Sort by last modified"
                aria-pressed={selectedSortMode === 'last-modified'}
              >
                <SortByLastModifiedIcon />
              </button>
            </div>
            <span className="db-explorer-action-divider" aria-hidden="true" />
          </>
        }
        actions={toolbarActions}
      />
      {onImportFiles && (
        <input
          ref={importInputRef}
          type="file"
          multiple
          hidden
          accept={IMPORT_ACCEPT}
          aria-label="Choose files to import"
          onChange={handleImportPicked}
        />
      )}

      {onMoveToWorkspace && (
        <div className="db-transient-move">
          {!movePanelOpen ? (
            <button
              type="button"
              className="db-transient-move-trigger"
              onClick={() => {
                setMoveWorkspaceError(null);
                setMovePanelOpen(true);
              }}
            >
              Copy this into a workspace
            </button>
          ) : (
            <form
              className="db-transient-move-form"
              aria-label="Copy this into a workspace"
              onSubmit={(event) => {
                event.preventDefault();
                void handleMoveToWorkspace();
              }}
            >
              <label className="db-transient-move-label" htmlFor="db-transient-move-destination">
                Copy this document into
              </label>
              <select
                id="db-transient-move-destination"
                className="db-transient-move-select"
                value={moveDestinationId}
                disabled={movingToWorkspace || moveDestinations.length === 0}
                onChange={(event) => {
                  setMoveDestinationId(event.currentTarget.value);
                  setMoveWorkspaceError(null);
                }}
              >
                {moveDestinations.map((destination) => (
                  <option key={destination.id} value={destination.id}>
                    {destination.name}
                  </option>
                ))}
              </select>
              {moveDestinations.length === 0 && (
                <p className="db-transient-move-hint">Open or create another workspace first.</p>
              )}
              {moveWorkspaceError && (
                <div className="db-transient-move-error" role="alert">
                  {moveWorkspaceError}
                </div>
              )}
              <div className="db-transient-move-actions">
                <button
                  type="button"
                  className="db-transient-move-cancel"
                  disabled={movingToWorkspace}
                  onClick={() => {
                    setMoveWorkspaceError(null);
                    setMovePanelOpen(false);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="db-transient-move-submit"
                  disabled={movingToWorkspace || !moveDestinationId}
                >
                  {movingToWorkspace ? 'Copying…' : 'Copy'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* New item input */}
      {newItemType && (
        <div className="db-new-item">
          <form
            className={`db-new-item-row db-new-item-row--${newItemType}`}
            aria-busy={newItemCreationPending}
            onSubmit={(e) => {
              e.preventDefault();
              void handleNewItemSubmit();
            }}
          >
            <input
              className="db-new-item-input"
              placeholder={newItemType === 'file' ? 'filename' : 'folder-name'}
              value={newItemName}
              aria-label={newItemType === 'file' ? 'New file name' : 'New folder name'}
              aria-invalid={newItemError !== null}
              aria-describedby={
                [newItemFolder ? NEW_ITEM_PLACE_ID : null, newItemError ? NEW_ITEM_ERROR_ID : null]
                  .filter((id) => id !== null)
                  .join(' ') || undefined
              }
              disabled={newItemCreationPending}
              onChange={(e) => {
                setNewItemName(e.target.value);
                // The name changed, so the previous complaint about it no
                // longer applies.
                setNewItemError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setNewItemType(null);
                  setNewItemName('');
                  setNewFileFormat(defaultNewFileFormat);
                  setNewItemError(null);
                }
              }}
              autoFocus
            />
            {newItemType === 'file' ? (
              <div className="db-new-item-file-controls">
                <select
                  className="db-new-item-format"
                  aria-label="New file type"
                  aria-describedby={newFileFormatHint(newFileFormat) ? NEW_ITEM_HINT_ID : undefined}
                  value={newFileFormat}
                  disabled={newItemCreationPending}
                  onChange={(event) => {
                    setNewFileFormat(event.currentTarget.value as NewFileFormat);
                    setNewItemError(null);
                  }}
                >
                  <NewFileFormatOptions />
                </select>
                <button type="submit" className="db-new-item-add" disabled={newItemCreationPending}>
                  {newItemCreationPending ? 'Adding…' : 'Add'}
                </button>
              </div>
            ) : (
              <button type="submit" className="db-new-item-add" disabled={newItemCreationPending}>
                {newItemCreationPending ? 'Adding…' : 'Add'}
              </button>
            )}
          </form>
          {newItemFolder && (
            <p id={NEW_ITEM_PLACE_ID} className="db-new-item-place">
              {newItemType === 'file' ? 'New file goes in ' : 'New folder goes in '}
              <span className="db-new-item-place-name">{normalisePath(newItemFolder)}</span>
            </p>
          )}
          {newItemType === 'file' && newFileFormatHint(newFileFormat) && (
            <p id={NEW_ITEM_HINT_ID} className="db-new-item-hint">
              {newFileFormatHint(newFileFormat)}
            </p>
          )}
          {newItemError && (
            <div id={NEW_ITEM_ERROR_ID} className="db-tree-error" role="alert">
              {newItemError}
            </div>
          )}
        </div>
      )}

      {moveError && (
        <div className="db-tree-error" role="alert">
          {moveError}
        </div>
      )}

      {tree.rootIssue && (
        <div
          className="db-tree-error"
          role="alert"
          data-directory-path={tree.rootIssue.directoryPath}
        >
          <span>{readIssueText(tree.rootIssue)}</span>{' '}
          <button
            type="button"
            className="db-tree-error-retry"
            onClick={() => void tree.retryDirectory('')}
          >
            Retry
          </button>
          {renderIssueActions(tree.rootIssue)}
        </div>
      )}

      {versionsElsewhere.length > 0 && (
        <div className="db-tree-versions" role="status">
          <span>
            {versionsElsewhere.length === 1
              ? `${displayFileName(versionsElsewhere[0]!.path.split('/').pop() ?? '')} has ${describeVersionCount(versionsElsewhere[0]!.count)}`
              : `${versionsElsewhere.length.toLocaleString()} documents have other versions to review`}
          </span>
          <button type="button" onClick={openNextToReview}>
            {versionsElsewhere.length === 1 ? 'Open' : 'Open next'}
          </button>
        </div>
      )}

      {/* Tree — role="tree" only when there are real treeitem children; the
          loading/empty states get a status role so axe doesn't flag the
          tree as missing required children. */}
      {tree.loading || loading ? (
        <div className="db-tree" role="status" aria-live="polite">
          <div className="db-tree-loading">Loading...</div>
        </div>
      ) : filterVisibleFileEntries(tree.entries, hiddenPaths).length === 0 ? (
        <div className="db-tree">
          <div className="db-tree-empty">No files yet</div>
        </div>
      ) : (
        <div
          ref={treeRef}
          className={`db-tree ${dropTarget === '' ? 'db-tree--drop-target' : ''}`}
          role="tree"
          aria-label="Files"
          onDragOver={handleRootDragOver}
          onDrop={handleRootDrop}
          onKeyDown={handleTreeKeyDown}
        >
          {renderEntries(tree.entries, 0)}
        </div>
      )}
    </div>
  );
});
