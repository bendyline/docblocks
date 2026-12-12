import { dismissTopmostDialog } from '../components/dialog-stack.js';
import type { AiAutoVideoHost, AiPanel } from '../Ai/AiEditorAssistant.js';
import type { HostFileSystemProvider } from '@bendyline/docblocks/filesystem/host';
import { prepareHostLifecycle } from './host-lifecycle.js';
import {
  readStableFileSnapshot,
  useExternalDocumentObserver,
} from './useExternalDocumentObserver.js';
import { createPresentationAssistant } from '../Presentation/presentation-assistant.js';
import { createStudyAssistant } from '../Study/study-assistant.js';
/**
 * DocBlocksShell -- top-level layout component.
 *
 * Composes the left sidebar (app menu header, then the FileExplorer, whose
 * toolbar leads with the WorkspacePicker) with the center editor area
 * (squisq EditorShell).
 */

import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  lazy,
  Suspense,
  type ReactNode,
} from 'react';
import type {
  CalcEngineFactory,
  EditorColorScheme,
  EditorView,
  FindRequest,
  NavigationSheetPanel,
  ProofingCapability,
  ProofingIgnoreStore,
  ViewMenuToggleItem,
  ViewPreferences,
} from '@bendyline/squisq-editor-react';
import type { CodeBlockCopyHandler } from '@bendyline/squisq-react';
import type { WikiLinkSupport } from '@bendyline/squisq/markdown';
import type { MediaProvider } from '@bendyline/squisq/schemas';
import type { FfmpegWasmLoadConfig } from '@bendyline/squisq-video';
import type { VideoExportPalette } from '@bendyline/squisq-video-react';
import type { MediaEditRenderManager } from '@bendyline/squisq-video-react/media-edit';
import {
  DocumentVersionManager,
  type PrunePolicy,
  type SaveVersionResult,
} from '@bendyline/squisq/versions';
import type {
  DbkWorkspaceSnapshot,
  FileSystemProvider,
  FileSystemEntry,
  FileSystemEntryMoveOptions,
  FileSystemSnapshotEntry,
  MemoryFileSystemProvider,
  NativeFolderUnavailable,
} from '@bendyline/docblocks/filesystem';
import {
  FileSystemContentContainer,
  createFileMediaProvider,
  decodeUtf8Text,
  FsError,
  getFileSystemProviderV2,
  imageEditCompanionPath,
  isEditableImagePath,
  isPermissionDeniedError,
  isMarkdownFileName,
  isQuotaExceededError,
  moveFileBetweenWorkspaces,
  moveFileSystemEntry,
  rewriteCompanionReferences,
  parseWorkspacePath,
  queryHandlePermission,
  requestHandlePermission,
  workspacePathContains,
  workspacePathDirname,
  workspacePathJoin,
  findWikiArticle,
  suggestWikiArticles,
} from '@bendyline/docblocks/filesystem';
import {
  createFileSystemDocumentTarget,
  DocumentCommitConflictError,
  DocumentSessionConflictError,
  type DocumentCommitTarget,
  type DocumentSession,
  type DocumentSessionEditScope,
} from '@bendyline/docblocks/document';
import { createMediaProviderFromContainer, type ContentContainer } from '@bendyline/squisq/storage';
import {
  getDocBlocksHost,
  getHostEnvironment,
  hasDocBlocksHost,
  hostSupports,
  maybeGetDocBlocksHost,
} from '@bendyline/docblocks/host';
import type {
  AiChatRequest,
  AiWorkspacePassage,
  ElectronWorkspaceInfo,
  OpenRequest,
  WorkspacePassageReference,
} from '@bendyline/docblocks/host';
import {
  parseSharedDocumentHash,
  type SharedDocumentMode,
  type SharedDocumentPayload,
} from '@bendyline/docblocks/share';
import type { WorkspaceDescriptor } from '@bendyline/docblocks/workspace';
import {
  ensureDefaultWorkspace,
  getWorkspace,
  listWorkspaces,
  reconcileElectronWorkspaceDescriptors,
  removeWorkspace,
  saveWorkspace,
  touchWorkspace,
  registerTransientWorkspace,
  getTransientWorkspace,
  unregisterTransientWorkspace,
  appendWorkspaceBackup,
  finishWorkspaceBackup,
  readWorkspaceDigests,
  type BackupWorkspace,
} from '@bendyline/docblocks/workspace';
import { AppMenu, type AppSettingsSection } from '../AppMenu/AppMenu.js';
import {
  DEVICE_WORKSPACE_ID,
  chooseUnfiledDrawer,
  declineInboxIds,
  fileIncomingDocument,
  isPhoneInboxPath,
  listPhoneInbox,
  loadDeclinedInboxIds,
  type PhoneInboxItem,
} from './incoming-share.js';
import { restoreBrowserBackup } from './restore-backup.js';
import { pickEmptyDocumentPrompt, useResponsivePreviewViewportPreset } from '../editor.js';
import {
  FileExplorer,
  type FileExplorerHandle,
  type FileExplorerSortMode,
  type FileTreeChange,
  type FileTreeIssueAction,
  type FileTreeMutationHandler,
} from '../FileExplorer/FileExplorer.js';
import type { FileTreeReadIssue } from '../FileExplorer/useFileTree.js';
import { DocumentTitleField } from './DocumentTitleField.js';
import { filterVisibleFileEntries } from '../FileExplorer/entry-visibility.js';
import { indexFolderContents } from '../FileExplorer/folder-contents.js';
import { renameDraft, renamedFileName, titleFieldName } from '../FileExplorer/file-names.js';
import { WorkspacePicker } from '../WorkspacePicker/WorkspacePicker.js';
import { WorkspaceSettingsButton } from '../WorkspacePicker/WorkspaceSettingsButton.js';
import { BackupIcon, SplitViewIcon } from '../icons.js';
import { WorkspaceSettingsDialog } from '../WorkspacePicker/WorkspaceSettingsDialog.js';
import { useWorkspaceSettings } from '../WorkspaceSettings/useWorkspaceSettings.js';
import { useWorkspaceOutputs } from '../WorkspaceSettings/useWorkspaceOutputs.js';
import {
  assertNotGeneratedCatalog,
  hiddenCatalogOutputPaths,
} from '../WorkspaceSettings/managed-outputs.js';
import {
  GeneratedCatalogPage,
  GeneratedFileFrame,
  type GeneratedCatalogPageProps,
} from '../WorkspaceSettings/GeneratedFileView.js';
import {
  isEmptyWorkspaceSettingsPatch,
  resolveCatalogOutputs,
  resolveWorkspaceDefaultThemeId,
  resolveWorkspaceOutputTemplate,
  resolveWorkspaceSiteUrl,
  type WorkspaceSettingsPatch,
} from '@bendyline/docblocks/workspace-settings';
import {
  useDocumentSessionController,
  useDocumentSessionValue,
} from '../hooks/useDocumentSession.js';
import {
  sameShellSessionView,
  selectContent,
  selectFrontmatterBlock,
  selectShellSessionView,
} from './session-view.js';
import {
  ExportToolbarControls,
  type ExportDestinationAdapter,
} from '../Export/DeferredExportToolbarControls.js';
import { createBrowserSaveAsAdapter } from '../Export/browser-save.js';
import { saveBlobToHost } from '../Export/host-export-save.js';
import { createImageSaveOutput } from '../Export/image-save.js';
import { sharedDocumentFilename } from '../Export/shared-document.js';
import { GitContext } from '../Git/GitContext.js';
import { useGit } from '../Git/useGit.js';
// The editor is only needed after a document and its media container are
// ready. Workspace chrome stays interactive while this large feature loads.
let editorShellModulePromise: Promise<typeof import('./LazyEditorShell.js')> | null = null;

function loadEditorShell(): Promise<typeof import('./LazyEditorShell.js')> {
  editorShellModulePromise ??= (async () => {
    const workersReady = (globalThis as { docBlocksMonacoWorkersReady?: Promise<unknown> })
      .docBlocksMonacoWorkersReady;
    const editorReady = import('./LazyEditorShell.js');
    // Worker setup is an enhancement; a host that cannot install language
    // workers must not make the document editor unavailable. Start the editor
    // request at the same time so worker wiring never serializes the large
    // editor chunk behind its own host-facing bootstrap.
    const [editorModule] = await Promise.all([editorReady, workersReady?.catch(() => undefined)]);
    return editorModule;
  })();
  return editorShellModulePromise;
}

const EditorShell = lazy(loadEditorShell);

/** A generated catalog page showing the session's text as it changes. */
function SessionCatalogPage({
  session,
  ...props
}: Omit<GeneratedCatalogPageProps, 'html'> & {
  session: Pick<DocumentSession, 'subscribe' | 'getSnapshot'>;
}) {
  const html = useDocumentSessionValue(session, selectContent);
  return <GeneratedCatalogPage html={html} {...props} />;
}
const DocumentConflictDialog = lazy(() => import('./DocumentConflictDialog.js'));
// Reads the editor context, so a static import would pull the editor into the entry.
const NewDocumentCaret = lazy(() =>
  import('./NewDocumentCaret.js').then((m) => ({ default: m.NewDocumentCaret })),
);
// Reads the editor context too, for the same reason.
const ShowWriteView = lazy(() =>
  import('./ShowWriteView.js').then((m) => ({ default: m.ShowWriteView })),
);
// And so does this one.
const LinkedTitle = lazy(() =>
  import('./LinkedTitle.js').then((m) => ({ default: m.LinkedTitle })),
);
// The git dialogs/status bar only ever render under the Electron host, so
// they load as a split chunk -- the site never pays for them (the entry
// bundle budget is enforced by scripts/check-bundle-size.ts).
const GitUI = lazy(() => import('../Git/GitUI.js').then((m) => ({ default: m.GitUI })));
const QuickOpenDialog = lazy(() =>
  import('../QuickOpen/QuickOpenDialog.js').then((m) => ({ default: m.QuickOpenDialog })),
);
const KeyboardShortcutsDialog = lazy(() =>
  import('./KeyboardShortcutsDialog.js').then((m) => ({ default: m.KeyboardShortcutsDialog })),
);
const RecentlyDeletedDialog = lazy(() =>
  import('./RecentlyDeletedDialog.js').then((m) => ({ default: m.RecentlyDeletedDialog })),
);
const TrackChecklist = lazy(() =>
  import('../Home/TrackChecklist.js').then((m) => ({ default: m.TrackChecklist })),
);
const WorkspaceSearchPanel = lazy(() =>
  import('../WorkspaceSearch/WorkspaceSearchPanel.js').then((m) => ({
    default: m.WorkspaceSearchPanel,
  })),
);
const GitGrantNotice = lazy(() =>
  import('../Git/GitGrantNotice.js').then((m) => ({ default: m.GitGrantNotice })),
);
const GitToolbarControl = lazy(() =>
  import('../Git/GitToolbarControl.js').then((m) => ({ default: m.GitToolbarControl })),
);
const AiToolbarControl = lazy(() =>
  import('../Ai/AiEditorAssistant.js').then((module) => ({
    default: module.AiToolbarControl,
  })),
);
const AiReviewPanel = lazy(() =>
  import('../Ai/AiEditorAssistant.js').then((module) => ({
    default: module.AiReviewPanel,
  })),
);
const AiIllustratePanel = lazy(() =>
  import('../Ai/AiDiagrams.js').then((module) => ({
    default: module.AiIllustratePanel,
  })),
);
const AiImagePanel = lazy(() =>
  import('../Ai/AiImagePanel.js').then((module) => ({
    default: module.AiImagePanel,
  })),
);
const AiAskPanel = lazy(() =>
  import('../Ai/AiAskPanel.js').then((module) => ({
    default: module.AiAskPanel,
  })),
);
// Home, Tasks, and the pages of folders that say what they are for.
const ShellPage = lazy(() =>
  import('../Home/pages.js').then((module) => ({ default: module.ShellPage })),
);
const KindFolderPage = lazy(() =>
  import('../Home/pages.js').then((module) => ({ default: module.KindFolderPage })),
);
const AskPage = lazy(() =>
  import('../Home/AskPage.js').then((module) => ({ default: module.AskPage })),
);
const DocumentPropertiesStrip = lazy(() =>
  import('../Properties/DocumentPropertiesStrip.js').then((module) => ({
    default: module.DocumentPropertiesStrip,
  })),
);
const VoiceNoteStrip = lazy(() =>
  import('../VoiceNotes/VoiceNoteStrip.js').then((module) => ({
    default: module.VoiceNoteStrip,
  })),
);
const TextFromNarration = lazy(() =>
  import('../Speech/TextFromNarration.js').then((module) => ({
    default: module.TextFromNarration,
  })),
);
const SpeechToolbarControl = lazy(() =>
  import('../Speech/SpeechToolbarControl.js').then((module) => ({
    default: module.SpeechToolbarControl,
  })),
);
const SpeechMenuBridge = lazy(() =>
  import('../Speech/SpeechToolbarControl.js').then((module) => ({
    default: module.SpeechMenuBridge,
  })),
);
import { createSpeechInputProvider } from '../Speech/speech-input-provider.js';
import { useSpeechStatus } from '../Speech/useSpeechStatus.js';
import {
  loadVersioningPreference,
  resolveVersioningEnabled,
  saveVersioningPreference,
  type VersioningPreference,
} from '../preferences/versioning.js';
import {
  DB_CHROME_COLORS,
  loadAccentColor,
  loadThemePreference,
  saveAccentColor,
  saveThemePreference,
  loadInterfaceFont,
  saveInterfaceFont,
  type AccentColor,
  type InterfaceFontPreference,
  type ThemePreference,
} from '../preferences/theme.js';
import {
  loadWriteCanvasPreferences,
  resolveWriteCanvasFonts,
  saveWriteCanvasPreferences,
  type WriteCanvasPreferences,
} from '../preferences/write-canvas.js';
import {
  loadProofingPreferences,
  saveProofingPreferences,
  type ProofingPreferences,
} from '../preferences/proofing.js';
import { loadQuickJotVisible, saveQuickJotVisible } from '../preferences/quick-jot.js';
import { forgetJotDraft } from '../QuickJot/draft.js';
import { QuickJot } from '../QuickJot/QuickJot.js';
import { createQuickJotActions } from '../QuickJot/quick-jot-actions.js';
import { retainFileSystemProvider } from '../provider-lease.js';
import { titleForSelectedFile, useDocumentTitle } from './document-title.js';
import { decodeDbkWorkspace } from './dbk-import.js';
import { resolveShellEditorLinkTarget } from './editor-link-navigation.js';
import { ensureShellWikiArticle, wikiArticleExtension, wikiFileSetKey } from './wiki-articles.js';
import { importDroppedFiles, summariseImport } from './import-files.js';
import { createImageWriteBack } from './image-write-back.js';
import { importingMessage } from './import-file-types.js';
import {
  createNewOutsideInDocument,
  createOutsideInContentContainer,
  createOutsideInDocumentTarget,
  defaultOutsideInLayoutMode,
  enableOutsideInMarkdownEditing,
  loadEditableShellDocument,
  findPageTemplates,
  removeOutsideInCompanion,
  rerenderPagesUsingTemplate,
  resolveOutsideInLayout,
  relocateOutsideInLayout,
  withOutsideInMetadata,
  type EditableShellDocument,
  type EditableOutsideInDocument,
  type OutsideInLayout,
  type OutsideInRenderOptions,
} from './outside-in.js';
import { providerEntryExists, removeProviderEntry, writeProviderText } from './provider-io.js';
import { usePromptDialog } from '../components/usePromptDialog.js';
import { useConfirmDialog } from '../components/useConfirmDialog.js';
import {
  NewDocumentGallery,
  type NewDocumentGalleryChoice,
} from '../components/NewDocumentGallery.js';
import {
  firstFreeDocumentPath,
  firstFreeRenamePath,
  newDocumentMarkdown,
} from './new-document-templates.js';
import { startTypedWhileOpening, type TypedWhileOpening } from './typedWhileOpening.js';
import { EditorErrorBoundary } from './EditorErrorBoundary.js';
import { localDateStamp } from '../local-date.js';
import { openExternalUrl } from '../external-url.js';
import { friendlyWorkspaceLocation } from '../workspace-location.js';
import {
  loadPageTemplateEngine,
  readOutsideInHtmlOutput,
  setOutsideInPdfWorker,
  type OutsideInHtmlOutput,
} from './outside-in-contract.js';
import { newFileHtmlOutput, type NewFileFormat } from '../FileExplorer/new-file-formats.js';
import {
  DEFAULT_NEW_FILE_FORMAT,
  loadLastNewFileFormat,
  saveLastNewFileFormat,
} from '../preferences/new-file-format.js';
import { resolveShellTheme } from './resolve-theme.js';
import { buildIssueReportUrl } from './issue-report.js';
import { loadLastState, saveLastState } from './last-state.js';
import { createLocalProofingIgnoreStore } from '../Proofing/proofing-ignores.js';
import {
  isWelcomeGatewayDismissed,
  loadFileExplorerSortMode,
  loadSidebarWidth,
  loadViewPreferences,
  loadSidebarPreference,
  markWelcomeGatewayDismissed,
  saveSidebarPreference,
  saveSidebarWidth,
  saveFileExplorerSortMode,
  saveViewPreferences,
  SIDEBAR_COLLAPSE_THRESHOLD,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from './shell-preferences.js';
import {
  resolveLayoutMode,
  toggledSidebarPreference,
  type DbSidebarPreference,
} from '../layout/form-factor.js';
import { useFormFactor } from '../layout/useFormFactor.js';
import { useInert } from '../layout/useInert.js';
import { useKeyboardInset } from '../layout/useKeyboardInset.js';
import { useFormFactorAttributes } from '../layout/useFormFactorAttributes.js';
import { useInterfaceFontAttribute } from '../layout/useInterfaceFontAttribute.js';
import { useEdgeSwipe } from './useEdgeSwipe.js';
import { useEditorFileDrop } from './useEditorFileDrop.js';
import { useDeferredShortcut } from './useDeferredShortcut.js';
import { useShellShortcuts, type ShellShortcutHandlers } from './useShellShortcuts.js';
import { findShortcutLabel, isApplePlatform, shortcutLabel } from './keyboard-shortcuts.js';
import type { QuickOpenItem, QuickOpenPin } from '../QuickOpen/quick-open-ranking.js';
import type { WorkspaceSearchOpenRequest } from '../WorkspaceSearch/WorkspaceSearchPanel.js';
import { findRequestForSearchOpen } from '../WorkspaceSearch/search-find-request.js';
import { FindButton } from '../components/FindButton.js';
import { focusFindInput } from '../components/find-input.js';
import { DocumentConflictNotice } from './DocumentConflictNotice.js';
import { DocumentVersionsLayer } from './DocumentVersionsLayer.js';
import { autoSavePacingFor } from './synced-storage.js';
import {
  clearRegeneratedPageTemplateWarning,
  isPageTemplateWarningFor,
  nextPageTemplateWarning,
  pageTemplateWarningFor,
  type PageTemplateWarning,
} from './page-template-warning.js';
import { UpdateAvailableNotice } from './UpdateAvailableNotice.js';
import { CompactWelcomeScreen, WelcomeScreen } from './WelcomeScreen.js';
import {
  fileStemForTitle,
  kindFolderFor,
  kindFoldersOf,
  locateTask,
  markdownFileNameForTitle,
  orderBuckets,
  titleOfFileName,
  type FolderKind,
} from '@bendyline/docblocks/folders';
import { DOCUMENT_PROPERTY_KEYS, localDateOf } from '@bendyline/docblocks/properties';
import { createPageActions, describeActionError } from '../Home/page-actions.js';
import { amendDigestAfterToggle, toggleTaskElsewhere } from '../Home/elsewhere-tasks.js';
import { keepDocumentVersion } from '../Home/keep-version.js';
import type { FeatureOffers, ShellPageContext, VoiceNotesContext } from '../Home/page-context.js';
import {
  describeChoice,
  type FolderChoice,
  type WorkspaceFolderSource,
} from '../FolderPicker/folder-tree.js';
import { listProviderFolders } from '../FolderPicker/list-folders.js';
import { ShellNav, type ShellNavItem } from '../Home/ShellNav.js';
import { voiceNoteHeading } from '@bendyline/docblocks/voice-notes';
import { RecordingChip } from '../VoiceNotes/RecordingChip.js';
import type { VoiceNoteFiles } from '../VoiceNotes/VoiceNoteStrip.js';
import type { FinishedVoiceNote } from '../VoiceNotes/voice-note-session.js';
import { canRecordVoiceNotes } from '../VoiceNotes/web-voice-recorder.js';
import { loadVoiceNotesUsed, saveVoiceNotesUsed } from '../preferences/voice-notes.js';
import {
  buildShellPageHash,
  parseShellPageHash,
  type ShellPageLocation,
  type ShellRoute,
} from '../Home/shell-routes.js';
import { useToday } from '../Home/useToday.js';
import { loadLaunchView } from '../preferences/launch-view.js';
import {
  loadReminderPreferences,
  saveReminderPreferences,
  type ReminderPreferences,
} from '../preferences/reminders.js';
import { useReminderSync } from '../Home/useReminderSync.js';
import { taskFacts } from '../Ai/task-context.js';
import { useWorkspaceTasks } from '../Home/useWorkspaceTasks.js';
import { parseHomeDigest, projectHomeDigest, recentDocuments } from '../Home/home-digest.js';
import { RecentDocumentCards } from '../Home/RecentlyEdited.js';
import { createSearchTextStore } from '../WorkspaceSearch/search-text-store.js';
import { useHomeDigests, type HomeDigestSources } from '../Home/useHomeDigests.js';
import { sectionTasks, type TaskItem } from '../Tasks/task-model.js';
import { createProviderTaskGateway, type TaskGateway } from '../Tasks/task-operations.js';
import { moveToRecovery } from './recently-deleted.js';
import { SharedCopyNotice } from './SharedCopyNotice.js';
import { PasteDocumentDialog } from './PasteDocumentDialog.js';
import {
  fileNameForPastedTitle,
  pastedContentToMarkdown,
  titleForPastedMarkdown,
  type PastedContent,
} from './pasted-document.js';
import { WindowDragGrip } from './WindowDragGrip.js';
import { useDocumentLinkProvider } from './useDocumentLinkProvider.js';
import {
  useWorkspaceIndex,
  type WorkspaceIndexMode,
  type WorkspaceIndexWorkerOption,
} from '../WorkspaceIndex/useWorkspaceIndex.js';
import {
  useOtherWorkspaceIndexes,
  type OtherWorkspaceSources,
} from '../WorkspaceIndex/useOtherWorkspaceIndexes.js';
import { useHostSemanticSearch, useWarmEmbedder } from '../WorkspaceIndex/host-embedder.js';
import {
  findTextForPassage,
  findWorkspacePassages,
  aiRunsRemotely,
  withWorkspaceGrounding,
  workspaceCatalogId,
} from '../Ai/workspace-grounding.js';
import type { AskAccess } from '../Ai/ask-access.js';
import type { AskNotice } from '../Ai/AiAskPanel.js';
import type { ChangeTarget, StagedChange } from '../Ai/ask-changes.js';
import type { AskActions } from '../Ai/ask-proposals.js';
import type { AskTurnFacts } from '../Ai/ask-turn.js';
import { createIndexAskWorkspace, type AskWorkspace } from '../Ai/ask-workspace.js';
import { useAiInvitation } from '../Ai/ai-invitation.js';
import { isAiOffered, isAiOptedOut, useOptionalAiStatus } from '../Ai/ai-status.js';
import type { AskChat, AskTools, AskTurn, WorkspaceAskSession } from '../Ai/workspace-ask.js';
import type { ChatStore } from '../Ai/ask-chats.js';
import type { AskChats } from '../Ai/AskChatList.js';
import { chatDocumentPaths, listChats } from '../Ai/chat-folders.js';
import {
  loadWorkspaceGroundingChoices,
  saveWorkspaceGroundingChoices,
  workspaceGroundingEnabled,
} from '../preferences/ai-workspace.js';
import {
  keepsSearchIndex,
  loadSearchIndexChoices,
  saveSearchIndexChoices,
} from '../preferences/search-index.js';
import {
  loadSemanticSearchEnabled,
  saveSemanticSearchEnabled,
} from '../preferences/semantic-search.js';
import { loadSearchAllWorkspaces, saveSearchAllWorkspaces } from '../preferences/search-scope.js';
import {
  forgetRecentDocuments,
  loadRecentDocuments,
  recordRecentDocument,
  relocateRecentDocuments,
} from '../WorkspaceIndex/recent-documents.js';
import { WorkspaceAuthorityBarrier } from './workspace-authority-barrier.js';
import {
  addLooseFileMediaToSession,
  copyTransientWorkspaceContents,
  copyWorkspaceContents,
  removeCopiedEntries,
} from './transient-workspace-move.js';
import { DeviceStorageNotice } from './DeviceStorageNotice.js';
import {
  createDocumentRelativeMediaReader,
  createMediaContainer,
  looseFileMediaReader,
} from './document-relative-media.js';
import { createNativeFileActions } from './native-file-actions.js';
import { OpeningNotice } from './OpeningNotice.js';
import { useOpeningNotice } from './useOpeningNotice.js';
import { openFailureText } from './open-failure-text.js';
import {
  isAppDefaultWorkspace,
  isWelcomeDocumentPath,
  WELCOME_DOCUMENT_PATH,
  welcomeDocumentContent,
} from './welcome-document.js';
import {
  loadPinnedDocuments,
  missingPinnedDocumentMessage,
  movePinnedDocumentsToWorkspace,
  pinnedDocumentKey,
  relocatePinnedDocumentToWorkspace,
  relocatePinnedDocuments,
  removePinnedDocument,
  renamePinnedDocumentWorkspace,
  savePinnedDocuments,
  togglePinnedDocument,
  type PinnedDocument,
  type PinnedDocumentAvailability,
  type PinnedDocumentListItem,
} from './pinned-documents.js';

const DOCBLOCKS_VIDEO_EXPORT_PALETTE: Partial<VideoExportPalette> = Object.freeze({
  overlay: 'rgba(0, 0, 0, 0.72)',
  // A dialog floats over the chrome, so it takes the raised surface.
  surface: 'var(--db-bg-raised)',
  control: 'var(--db-bg-subtle)',
  border: 'var(--db-border-strong)',
  text: 'var(--db-text)',
  heading: 'var(--db-text)',
  label: 'var(--db-text-secondary)',
  muted: 'var(--db-text-muted)',
  secondary: 'var(--db-accent-tint-strong)',
  primary: 'var(--db-accent)',
  primaryBorder: 'var(--db-accent-hover)',
  primaryText: 'var(--db-text-on-accent)',
  success: 'var(--db-git-added)',
  danger: 'var(--db-danger)',
});

let indexedDbFileSystemModule: Promise<
  typeof import('@bendyline/docblocks/filesystem/indexeddb')
> | null = null;
let memoryFileSystemModule: Promise<
  typeof import('@bendyline/docblocks/filesystem/memory')
> | null = null;
let nativeFileSystemModule: Promise<
  typeof import('@bendyline/docblocks/filesystem/native')
> | null = null;
let hostFileSystemModule: Promise<typeof import('@bendyline/docblocks/filesystem/host')> | null =
  null;

function loadIndexedDbFileSystem() {
  indexedDbFileSystemModule ??= import('@bendyline/docblocks/filesystem/indexeddb').catch(
    (error: unknown) => {
      indexedDbFileSystemModule = null;
      throw error;
    },
  );
  return indexedDbFileSystemModule;
}

function loadMemoryFileSystem() {
  memoryFileSystemModule ??= import('@bendyline/docblocks/filesystem/memory').catch(
    (error: unknown) => {
      memoryFileSystemModule = null;
      throw error;
    },
  );
  return memoryFileSystemModule;
}

function loadNativeFileSystem() {
  nativeFileSystemModule ??= import('@bendyline/docblocks/filesystem/native').catch(
    (error: unknown) => {
      nativeFileSystemModule = null;
      throw error;
    },
  );
  return nativeFileSystemModule;
}

function loadHostFileSystem() {
  hostFileSystemModule ??= import('@bendyline/docblocks/filesystem/host').catch(
    (error: unknown) => {
      hostFileSystemModule = null;
      throw error;
    },
  );
  return hostFileSystemModule;
}

/**
 * A browser folder workspace that could not open, why, and where to go once
 * it can: where startup was headed, or what the person clicked.
 */
interface FolderAccessRequest {
  readonly workspace: WorkspaceDescriptor;
  readonly filePath: string | null;
  readonly view?: EditorView;
  readonly reason: NativeFolderUnavailable;
}

/**
 * Whether opening a browser folder may ask the person for access. Only a
 * click may; anything else must restore silently or not at all.
 */
type FolderAccess = 'prompt' | 'silent';

/** Browser access the open document lost, which a click can ask for again. */
type LapsedSaveAccess =
  | { readonly kind: 'folder'; readonly workspaceId: string; readonly name: string }
  | { readonly kind: 'file'; readonly handle: FileSystemFileHandle; readonly name: string };

/**
 * Saves of the open document are failing. Latched from the session's error,
 * which clears on every keystroke and retry; released once a save succeeds
 * or another document opens.
 */
interface SaveFailure {
  readonly targetKey: string;
  readonly since: number;
  /** Set when the failure is lost browser access, so the notice can ask. */
  readonly access: LapsedSaveAccess | null;
  /** Failing long enough that retries are not going to fix it alone. */
  readonly overdue: boolean;
  readonly dismissed: boolean;
}

/**
 * How long ordinary save failures may go on before the notice appears.
 * Autosave retries at 1, 3 and 10 seconds; a passing hiccup never shows.
 */
const SAVE_FAILURE_NOTICE_DELAY_MS = 15_000;

async function createIndexedDbFileSystemProvider(id: string, label: string) {
  const { IndexedDBFileSystemProvider } = await loadIndexedDbFileSystem();
  return new IndexedDBFileSystemProvider(id, label);
}

async function createHostFileSystemProvider(
  id: string,
  label: string,
  rootPath: string,
): Promise<HostFileSystemProvider> {
  const { HostFileSystemProvider } = await loadHostFileSystem();
  return new HostFileSystemProvider(id, label, rootPath);
}

async function createMemoryFileSystemProvider(
  id: string,
  label: string,
): Promise<MemoryFileSystemProvider> {
  const { MemoryFileSystemProvider } = await loadMemoryFileSystem();
  return new MemoryFileSystemProvider(id, label);
}

function isMemoryWorkspaceProvider(
  provider: FileSystemProvider,
): provider is MemoryFileSystemProvider {
  const candidate = provider as Partial<MemoryFileSystemProvider>;
  return (
    typeof candidate.captureContents === 'function' &&
    typeof candidate.replaceContents === 'function' &&
    typeof candidate.treeVersion === 'number'
  );
}

export interface DocBlocksShellProps {
  /**
   * The theme to use before the user has an opinion. Omit or pass `'auto'` to
   * follow the OS. An explicit `'light'`/`'dark'` choice the user makes in
   * Settings outranks this — it is their app, not the host's.
   */
  theme?: EditorColorScheme | 'auto';
  /** Optional logo image URL for the app menu. */
  logoUrl?: string;
  /** The app-menu logo drawn for dark appearances (see AppMenu). */
  logoDarkUrl?: string;
  /** Version and surface label included in prefilled issue reports, e.g. `1.1.2 web`. */
  issueReportVersion?: string;
  /** ISO build date shown in About, e.g. `2026-07-15`. */
  appBuildDate?: string;
  /** Self-hosted ffmpeg.wasm core. Supplying it enables Animated GIF export. */
  ffmpegWasm?: FfmpegWasmLoadConfig;
  /**
   * URL of the self-hosted pdf.js worker (`pdfjs-dist/legacy/build/
   * pdf.worker.min.mjs`, the version Squisq's formats package pins).
   * Importing a PDF fails without it.
   */
  pdfWorkerSrc?: string;
  /**
   * Optional spreadsheet calculation backend. DocBlocks surfaces normally
   * pass the lazy IronCalc factory from the `calculation` package subpath;
   * omitting it keeps Squisq's in-house calculation tier.
   */
  calcEngineFactory?: CalcEngineFactory;
  /**
   * Grammar and spellcheck engine, normally a harper-backed provider pointed
   * at the surface's self-hosted WASM. Omit it and no proofing UI renders and
   * no engine bytes are ever fetched. Pass an *instance* to keep one warm
   * engine alive across shell remounts; pass a factory to let the editor own
   * its lifetime and dispose it on unmount.
   */
  proofing?: ProofingCapability | null;
  /**
   * Whether proofing checks documents by default once the capability is
   * present (default `true`). The user's session toggle and a document's
   * `squisq-proofing` frontmatter both outrank this.
   */
  proofingDefaultEnabled?: boolean;
  /**
   * Where dismissed ("Ignore") findings persist. Squisq never writes them into
   * the document, so without a store they last only for the session.
   *
   * Omit it and the shell keeps them in browser-local storage, scoped by
   * workspace and path like every other per-document preference. Pass `null`
   * to deliberately make dismissals session-only, or a store of your own to
   * put them somewhere else.
   */
  proofingIgnoreStore?: ProofingIgnoreStore | null;
  /** Stable host title used before a document opens and for the optional home document. */
  homeDocumentTitle?: string;
  /** Document path that represents the host's indexable home experience. */
  homeDocumentPath?: string;
  /**
   * Enable document version history. Snapshots are written under
   * `<basename>_files/.versions/` next to each markdown file (i.e., the
   * per-document container). Defaults to `true`.
   */
  allowVersioning?: boolean;
  /**
   * Override the document basename used in version filenames. Defaults
   * to the basename of the currently selected file.
   */
  versionBasename?: string;
  /** Prune policy applied after each successful save. Default: keep last 50. */
  versioningPrunePolicy?: PrunePolicy;
  /** Idle delay (ms) before the editor auto-saves a version. `0` disables. Default 5000. */
  versioningAutoSaveIdleMs?: number;
  /** Notified after each `saveVersion` attempt (saved=true and saved=false). */
  onSaveVersion?: (result: SaveVersionResult) => void;
  /** Optional escape hatch for hosts that want imperative access to the version manager. */
  versioningRef?: React.Ref<DocumentVersionManager | null>;
  /**
   * True when a new deploy is waiting (browser PWA hosts: a fresh service
   * worker finished installing). The shell shows an "Update available"
   * status-bar notice; clicking it opens a nearby Reload/Later prompt.
   */
  updateAvailable?: boolean;
  /** Activates the waiting update and reloads onto the new version. */
  onApplyUpdate?: () => void;
  /** Host-supplied content rendered at the right edge of the editor status bar. */
  statusBarSlotRight?: React.ReactNode;
  /**
   * When the shared workspace index (link picker, quick-open, search) reads
   * the workspace: `eager` once the app is idle (default), `on-demand` when a
   * feature first needs it (hosts whose listings are expensive), `off` never.
   */
  workspaceIndex?: WorkspaceIndexMode;
  /**
   * Runs the workspace index's analysis, storage and search in a worker
   * (`startWorkspaceIndexWorker` from `@bendyline/docblocks-react/workspace-index-worker`),
   * so it survives relaunches and ranks passages. Without it the index lives
   * in page memory for the session. Keep the object stable across renders.
   */
  workspaceIndexWorker?: WorkspaceIndexWorkerOption;
  /** Show Copy controls on ordinary fenced code blocks (default: true). */
  showCodeCopyButton?: boolean;
  /**
   * Optional host clipboard adapter. Browser hosts can omit this to use the
   * Clipboard API; Electron/native hosts should supply their trusted bridge.
   */
  onCopyCode?: CodeBlockCopyHandler;
  /** Whether the editor may expose microphone, camera, and screen recording. */
  allowRecording?: boolean;
  /**
   * Whether dictation may use the microphone. Defaults to `allowRecording`; a
   * host that qualifies microphone capture but not camera or screen recording
   * can allow dictation alone.
   */
  allowDictation?: boolean;
  /** Whether presentation may open a synchronized audience window. */
  allowPresentationWindow?: boolean;
  /** Whether presentation may enter the browser/Electron Fullscreen API. */
  allowPresentationFullscreen?: boolean;
  /**
   * Whether Narrate offers Pop out, which floats the prompter in a
   * picture-in-picture or popup window. Disable it where no float can outlive
   * the app's own screen, such as the mobile WebViews.
   */
  allowNarratePopOut?: boolean;
  /**
   * True once the app has been fully cached for offline use (browser PWA
   * hosts). Shown to the user once as a passive notice.
   */
  offlineReady?: boolean;
  /**
   * Called once, when startup has settled: the last document (or the route
   * in the URL) has been restored, the default workspace opened, or an error
   * shown in their place. Before then the shell can pass through placeholder
   * states — an empty workspace, a sidebar still loading — so a host holding
   * a splash screen over the shell drops it here.
   */
  onStartupSettled?: () => void;
  /**
   * What the first-run screen greets the user with, in place of "Welcome to
   * DocBlocks". A host whose own screen has just welcomed them (Android,
   * after asking for a folder) moves on instead of saying it twice.
   */
  firstRunGreeting?: string;
}

function useOsTheme(): 'light' | 'dark' {
  const [dark, setDark] = useState(
    () =>
      typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  return dark ? 'dark' : 'light';
}

/** How a document opens when it should not open in Write. */
interface DocumentOpenView {
  view: EditorView;
  sharedMode: SharedDocumentMode | null;
}

/** Encode workspace + optional file path into a URL hash. */
function buildHash(workspaceId: string, filePath?: string | null): string {
  const ws = encodeURIComponent(workspaceId);
  if (!filePath) return `#${ws}`;
  const fp = filePath.replace(/^\//, '');
  return `#${ws}/${encodeURIComponent(fp)}`;
}

/** Decode the current URL hash into workspace id + file path. */
function parseHash(): { workspaceId: string; filePath: string | null } | null {
  const raw = window.location.hash.slice(1);
  if (!raw) return null;
  try {
    const slashIdx = raw.indexOf('/');
    if (slashIdx === -1) {
      return { workspaceId: decodeURIComponent(raw), filePath: null };
    }
    return {
      workspaceId: decodeURIComponent(raw.slice(0, slashIdx)),
      filePath: '/' + decodeURIComponent(raw.slice(slashIdx + 1)),
    };
  } catch {
    return null;
  }
}

function dirnameOf(p: string): string {
  const clean = p.replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? '' : clean.slice(0, idx);
}

/** Squisq's `PageTemplateSettings`: the Document settings Page template field. */
interface PageTemplateOption {
  listTemplates: () => Promise<ReadonlyArray<{ value: string; label: string }>>;
  defaultLabel?: string;
}

/**
 * `EditorShell`'s `pageTemplates` prop, spread untyped so the shell also
 * builds against Squisq releases that predate it (they ignore it).
 */
function editorPageTemplateProps(pageTemplates: PageTemplateOption | null): object {
  return pageTemplates ? { pageTemplates } : {};
}

/**
 * `EditorShell`'s `documentHeaderSlot` (the row between the toolbar and the
 * document), spread untyped for the same reason: a Squisq release without it
 * leaves the row out and the document works as before. The keys the row
 * edits go with it (`hostFrontmatterKeys`), so Squisq's own Properties list
 * does not offer them a second time.
 */
function editorDocumentHeaderProps(header: ReactNode): object {
  return header ? { documentHeaderSlot: header, hostFrontmatterKeys: DOCUMENT_PROPERTY_KEYS } : {};
}

function basenameOf(p: string): string {
  const clean = p.replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? clean : clean.slice(idx + 1);
}

/** Strip the extension from a filename (`notes.md` -> `notes`). Matches
 *  squisq's `getDocBasename` convention so version snapshot filenames
 *  stay readable (`<basename>.<timestamp>.md`). */
function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

/** Write a new Markdown document; throws when a document already has that path. */
async function createMarkdownFile(
  provider: FileSystemProvider,
  path: string,
  content: string,
): Promise<void> {
  if (getFileSystemProviderV2(provider)) {
    try {
      await writeProviderText(provider, path, content, 'create');
    } catch (error: unknown) {
      if (error instanceof FsError && error.code === 'already-exists') {
        throw new Error('A document with that name already exists.');
      }
      throw error;
    }
  } else if (provider.commitFile) {
    const result = await provider.commitFile(path, content, null);
    if (result.status === 'conflict') {
      throw new Error('A document with that name already exists.');
    }
  } else {
    if (await providerEntryExists(provider, path)) {
      throw new Error('A document with that name already exists.');
    }
    await writeProviderText(provider, path, content);
  }
}

function normaliseProviderPath(p: string): string {
  const canonical = parseWorkspacePath(p);
  return canonical ? `/${canonical}` : '/';
}

function sameProviderPath(a: string, b: string): boolean {
  return normaliseProviderPath(a) === normaliseProviderPath(b);
}

function relocateProviderPath(path: string, oldPath: string, newPath: string): string {
  const current = normaliseProviderPath(path);
  const oldNormalised = normaliseProviderPath(oldPath);
  if (current !== oldNormalised && !current.startsWith(`${oldNormalised}/`)) return path;
  return `${newPath.replace(/\/+$/, '')}${current.slice(oldNormalised.length)}`;
}

function pathContains(parentPath: string, candidatePath: string): boolean {
  return workspacePathContains(parseWorkspacePath(parentPath), parseWorkspacePath(candidatePath));
}

async function readProviderDirectory(
  provider: FileSystemProvider,
  path: string,
): Promise<FileSystemEntry[]> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (!providerV2) return provider.readDirectory(path);
  const entries = await providerV2.readDirectory(parseWorkspacePath(path));
  return entries.map((entry) => ({ kind: entry.kind, name: entry.name, path: entry.path }));
}

async function readProviderText(
  provider: FileSystemProvider,
  path: string,
): Promise<string | null> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (!providerV2) return provider.readFile(path);
  const file = await providerV2.readFile(parseWorkspacePath(path));
  return file
    ? decodeUtf8Text(file.data, { label: 'The document', path: parseWorkspacePath(path) })
    : null;
}

async function pinnedProviderFileExists(
  provider: FileSystemProvider,
  path: string,
): Promise<boolean> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (!providerV2) return provider.exists(path);
  const entry = await providerV2.stat(parseWorkspacePath(path));
  if (!entry) return false;
  if (entry.kind !== 'file') throw new Error('The pinned path is no longer a document.');
  return true;
}

/** Delete one pinned file with the strongest conditional semantics offered by its provider. */
async function removePinnedProviderFile(
  provider: FileSystemProvider,
  path: string,
): Promise<boolean> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (providerV2) {
    const canonical = parseWorkspacePath(path);
    const entry = await providerV2.stat(canonical);
    if (!entry) return false;
    if (entry.kind !== 'file') throw new Error('The pinned path is no longer a document.');
    await providerV2.remove(canonical, {
      recursive: false,
      missing: 'error',
      expectedVersion: entry.version,
    });
    return true;
  }
  if (!(await provider.exists(path))) return false;
  await provider.delete(path);
  return true;
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Portable relative link from one workspace file to another. Walks up
 *  from the source's directory and back down to the target so the link
 *  survives folder reshuffles (`../sibling.md`, `subfolder/child.md`,
 *  `resume.md` for siblings at the workspace root). */
/**
 * Walk a FileSystemProvider and copy every file into a content container.
 * Kept outside the component so document commit targets and backup actions
 * share one implementation.
 */
async function copyProviderToContainer(
  src: FileSystemProvider,
  container: { writeFile: (path: string, data: ArrayBuffer | Uint8Array) => Promise<void> },
  pathPrefix: string,
): Promise<void> {
  const providerV2 = getFileSystemProviderV2(src);
  if (providerV2) {
    const snapshot = await providerV2.snapshot();
    for (const entry of snapshot.entries) {
      if (entry.kind !== 'file') continue;
      const rel = entry.path;
      const destination = pathPrefix ? `${pathPrefix}/${rel}` : rel;
      await container.writeFile(destination, entry.data);
    }
    return;
  }

  const stack: string[] = ['/'];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries = await readProviderDirectory(src, dir);
    for (const entry of entries) {
      if (entry.kind === 'directory') {
        stack.push(entry.path);
        continue;
      }
      const rel = entry.path.replace(/^\/+/, '');
      const zipPath = pathPrefix ? pathPrefix + '/' + rel : rel;
      const binary = await src.readBinary(entry.path);
      if (binary) await container.writeFile(zipPath, binary);
      else {
        const text = await src.readFile(entry.path);
        if (text === null) throw new Error(`The workspace changed while reading ${entry.path}.`);
        await container.writeFile(zipPath, new TextEncoder().encode(text));
      }
    }
  }
}

interface PendingDbkConflict {
  provider: MemoryFileSystemProvider;
  snapshot: DbkWorkspaceSnapshot;
}

type PinnedDocumentProviderAccess =
  | { kind: 'missing-workspace' }
  | { kind: 'unavailable'; workspace: WorkspaceDescriptor }
  | {
      kind: 'ready';
      workspace: WorkspaceDescriptor;
      provider: FileSystemProvider;
      owned: boolean;
    };

async function createHostProviderFromWorkspace(
  ws: WorkspaceDescriptor,
): Promise<HostFileSystemProvider | null> {
  if (!ws.rootPath) return null;
  try {
    await getDocBlocksHost().workspaces.register(ws.id);
  } catch {
    return null;
  }
  return createHostFileSystemProvider(ws.id, ws.name, ws.rootPath);
}

// Below these pane widths the view tabs take a row of their own and every
// remaining control drops below them. Electron needs the extra headroom
// because its caption buttons eat into the editor header; a browser tab has
// no such inset, so the site holds one row down to a narrower pane rather
// than spending 44px of chrome on a toolbar that was still mostly usable.
const DESKTOP_TOOLBAR_WRAP_WIDTH = 900;
const WEB_TOOLBAR_WRAP_WIDTH = 700;
/** How often an open document is re-checked on storage that cannot report changes. */
const UNWATCHED_DOCUMENT_HEARTBEAT_MS = 20_000;

function FolderGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7z" />
    </svg>
  );
}

function FileGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function CollapseSidebarGlyph() {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="7" y="10" width="50" height="44" rx="6" />
      <path d="M24 10v44" />
      <path d="m17 25-7 7 7 7" />
    </svg>
  );
}

export function DocBlocksShell({
  theme: hostTheme = 'auto',
  logoUrl,
  logoDarkUrl,
  issueReportVersion,
  appBuildDate,
  ffmpegWasm,
  pdfWorkerSrc,
  calcEngineFactory,
  proofing,
  proofingDefaultEnabled,
  proofingIgnoreStore,
  homeDocumentTitle,
  homeDocumentPath,
  allowVersioning = true,
  versionBasename,
  versioningPrunePolicy,
  versioningAutoSaveIdleMs,
  onSaveVersion,
  versioningRef,
  updateAvailable = false,
  onApplyUpdate,
  statusBarSlotRight,
  workspaceIndex: workspaceIndexMode = 'eager',
  workspaceIndexWorker,
  showCodeCopyButton = true,
  onCopyCode,
  allowRecording = true,
  allowDictation = allowRecording,
  allowPresentationWindow = true,
  allowPresentationFullscreen = true,
  allowNarratePopOut = true,
  offlineReady = false,
  onStartupSettled,
  firstRunGreeting,
}: DocBlocksShellProps) {
  const osTheme = useOsTheme();
  const [themePreference, setThemePreference] = useState<ThemePreference>(loadThemePreference);
  const [accentColor, setAccentColor] = useState<AccentColor>(loadAccentColor);
  const [interfaceFont, setInterfaceFont] = useState<InterfaceFontPreference>(loadInterfaceFont);
  const [writeCanvasSettings, setWriteCanvasSettings] = useState<WriteCanvasPreferences>(
    loadWriteCanvasPreferences,
  );
  // The editor takes squisq's WriteCanvasSettings shape: numeric levers plus the
  // font scheme resolved to header/body CSS families. `fontScheme` itself stays
  // in the persisted preferences (and drives the Settings picker) but is not a
  // squisq prop. DocBlocks' host stylesheet gives a named scheme precedence
  // over the active theme; the `theme` scheme omits these variables and falls
  // through to the theme typography.
  const editorWriteCanvasSettings = useMemo(
    () => ({
      textSize: writeCanvasSettings.textSize,
      lineSpacing: writeCanvasSettings.lineSpacing,
      ...resolveWriteCanvasFonts(writeCanvasSettings.fontScheme),
    }),
    [writeCanvasSettings],
  );
  // Settings choice > the host's `theme` prop > the OS. See resolve-theme.ts
  // for why that order. Stamped as `data-theme` on the shell root below.
  const resolvedTheme = resolveShellTheme({ preference: themePreference, hostTheme, osTheme });
  const hostAi = hostSupports('aiAssist') ? maybeGetDocBlocksHost()?.ai : undefined;
  // Every AI action that searches knowledge also carries passages from the
  // open workspace (set below, once the index and the open note are known).
  const workspaceGroundingRef = useRef<
    (request: AiChatRequest) => Promise<readonly AiWorkspacePassage[]>
  >(async () => []);
  const ai = useMemo(
    () =>
      hostAi
        ? withWorkspaceGrounding(hostAi, (request) => workspaceGroundingRef.current(request))
        : undefined,
    [hostAi],
  );

  const [groundingChoices, setGroundingChoices] = useState(loadWorkspaceGroundingChoices);
  const speech = hostSupports('speechModelManagement')
    ? maybeGetDocBlocksHost()?.speech
    : undefined;
  const trayMenu = hostSupports('trayIcon') ? maybeGetDocBlocksHost()?.menu : undefined;
  /** Bumped to open Settings, e.g. on Dictation when it needs a model first. */
  const [settingsRequest, setSettingsRequest] = useState<{
    count: number;
    section?: AppSettingsSection;
  }>({ count: 0 });
  const openDictationSettings = useCallback(
    () => setSettingsRequest(({ count }) => ({ count: count + 1, section: 'dictation' })),
    [],
  );
  const openNarrationSettings = useCallback(
    () => setSettingsRequest(({ count }) => ({ count: count + 1, section: 'narration' })),
    [],
  );
  const openAiSettings = useCallback(
    () => setSettingsRequest(({ count }) => ({ count: count + 1, section: 'ai' })),
    [],
  );
  const openSearchSettings = useCallback(
    () => setSettingsRequest(({ count }) => ({ count: count + 1, section: 'search' })),
    [],
  );
  // While AI is off, a device that runs a capable model is invited to turn it on.
  const aiInvitation = useAiInvitation(hostAi);
  const dismissAiInvitation = aiInvitation.dismiss;
  // AI Squisq's views offer — "Suggest with AI" in the Custom summary designer
  // (Write › Summarize) and Generate in Write › Study cards — only while AI is
  // on, or this device is invited to turn it on: hidden AI is not shown disabled.
  const aiStatus = useOptionalAiStatus(ai);
  const aiProviderRemote = aiStatus ? aiRunsRemotely(aiStatus) : false;
  const aiOffered = isAiOffered(aiStatus, aiInvitation.invite);
  const presentationAssistant = useMemo(
    () => (ai && aiOffered ? createPresentationAssistant(ai) : undefined),
    [ai, aiOffered],
  );
  const studyAssistant = useMemo(
    () => (ai && aiOffered ? createStudyAssistant(ai) : undefined),
    [ai, aiOffered],
  );
  const acceptAiInvitation = useCallback(async () => {
    dismissAiInvitation();
    // On before Settings opens, so it opens on the model download.
    await hostAi?.setPreferences({ enabled: true }).catch(() => undefined);
    openAiSettings();
  }, [hostAi, dismissAiInvitation, openAiSettings]);
  const speechStatus = useSpeechStatus(speech);
  // Squisq re-resolves a changed capability and cancels any session in
  // progress, so the provider must keep one identity for the bridge's life.
  const speechInput = useMemo(
    () =>
      speech && hostSupports('speechInput')
        ? createSpeechInputProvider(speech, { onRequestSetup: openDictationSettings })
        : null,
    [speech, openDictationSettings],
  );

  const handleThemeChange = useCallback((pref: ThemePreference) => {
    setThemePreference(pref);
    saveThemePreference(pref);
  }, []);

  // Keep the browser's theme-color metas in sync with the resolved theme so
  // the installed web app's titlebar (Window Controls Overlay caption area,
  // Android status bar) matches the shell chrome. Both media-attributed
  // metas are overwritten on purpose: an explicit user theme choice must
  // beat the OS media query. Electron paints its own titlebar.
  useEffect(() => {
    if (hostSupports('ownsWindowChrome') || typeof document === 'undefined') return;
    const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    metas.forEach((meta) => {
      meta.content = DB_CHROME_COLORS[resolvedTheme];
    });
  }, [resolvedTheme]);

  const handleAccentColorChange = useCallback((color: AccentColor) => {
    setAccentColor(color);
    saveAccentColor(color);
  }, []);

  const handleWriteCanvasSettingsChange = useCallback((settings: WriteCanvasPreferences) => {
    setWriteCanvasSettings(settings);
    saveWriteCanvasPreferences(settings);
  }, []);

  const [proofingPreferences, setProofingPreferences] =
    useState<ProofingPreferences>(loadProofingPreferences);
  const handleProofingPreferencesChange = useCallback((settings: ProofingPreferences) => {
    setProofingPreferences(settings);
    saveProofingPreferences(settings);
  }, []);

  const [quickJotVisible, setQuickJotVisible] = useState(loadQuickJotVisible);
  const quickJotSetting = useMemo(
    () => ({
      visible: quickJotVisible,
      onChange: (visible: boolean) => {
        setQuickJotVisible(visible);
        saveQuickJotVisible(visible);
      },
    }),
    [quickJotVisible],
  );
  /** True while Quick Jot holds the microphone; the editor's own dictation waits. */
  const [quickJotDictating, setQuickJotDictating] = useState(false);

  // Semantic search needs the host's embedding model and the worker index.
  const semanticSearchAvailable =
    workspaceIndexWorker !== undefined && hostSupports('semanticEmbeddings');
  const [semanticSearchEnabled, setSemanticSearchEnabled] = useState(loadSemanticSearchEnabled);
  const handleSemanticSearchChange = useCallback((enabled: boolean) => {
    setSemanticSearchEnabled(enabled);
    saveSemanticSearchEnabled(enabled);
  }, []);
  // Present whenever the host can embed, so the index keeps the model's
  // chunking (and its vectors) while the switch is off.
  const hostSemanticSearch = useHostSemanticSearch(semanticSearchAvailable);
  const workspaceEmbedder = hostSemanticSearch.embedder;

  const [viewPreferences, setViewPreferences] = useState<ViewPreferences>(loadViewPreferences);
  const handleViewPreferencesChange = useCallback((prefs: ViewPreferences) => {
    setViewPreferences(prefs);
    saveViewPreferences(prefs);
  }, []);
  const shellRef = useRef<HTMLDivElement>(null);
  const formFactor = useFormFactor(shellRef);
  const [sidebarPreference, setSidebarPreference] =
    useState<DbSidebarPreference>(loadSidebarPreference);
  const layoutMode = resolveLayoutMode(formFactor, sidebarPreference);
  // One pane at a time: the sidebar becomes an overlay drawer over the editor.
  const singlePane = layoutMode === 'single-pane';
  const updateSidebarPreference = useCallback((preference: DbSidebarPreference) => {
    setSidebarPreference(preference);
    saveSidebarPreference(preference);
  }, []);
  const defaultPreviewViewportPreset = useResponsivePreviewViewportPreset();
  // Keep a true first visit in the compact file pane so the product can
  // explain itself before opening a document. Once the one-time welcome has
  // been acknowledged, returning mobile users go straight back to the editor.
  const [mobileShowEditor, setMobileShowEditor] = useState(
    () => singlePane && isWelcomeGatewayDismissed(),
  );
  useEffect(() => {
    if (singlePane) void loadEditorShell();
  }, [singlePane]);
  // Publish the form factor to CSS. Stamped on <html> too, because Squisq
  // portals its menus outside the shell.
  useFormFactorAttributes(shellRef, formFactor, layoutMode, !mobileShowEditor);
  useInterfaceFontAttribute(interfaceFont);
  // Only touch devices raise an on-screen keyboard that overlaps the layout.
  useKeyboardInset(formFactor.pointer === 'coarse');
  // Exactly one pane is reachable while the drawer layout is active.
  const drawerOpen = singlePane && !mobileShowEditor;
  // Sidebar width -- persisted across sessions, dragged via the resizer
  // between sidebar and editor area. We track the "live" width during a
  // drag in a ref so each mousemove doesn't trigger a state update; only
  // setState on commit so React doesn't churn through every pixel.
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth);
  // Dragging the resizer below SIDEBAR_COLLAPSE_THRESHOLD sets the sidebar
  // preference to 'collapsed', which resolveLayoutMode turns into single-pane.
  // A "Restore split view" button exits it, and is only offered where the
  // viewport can actually hold both panes (splitPaneAllowed).
  const canRestoreSplitView = sidebarPreference === 'collapsed' && formFactor.splitPaneAllowed;
  // Files, in the Navigation column of Squisq's View menu beside its Outline.
  // It docks and undocks the file pane as the resizer and Restore split view
  // do, so it is listed only where the viewport can hold both panes. Narrower
  // layouts have the toolbar's own Files button for the drawer, which would
  // open under this menu, since toggles leave it open.
  const toggleDockedFilePane = useCallback(() => {
    const next = toggledSidebarPreference(layoutMode);
    updateSidebarPreference(next);
    // Collapse as the resizer does: single-pane, showing the document.
    if (next === 'collapsed') setMobileShowEditor(true);
  }, [layoutMode, updateSidebarPreference]);
  const viewMenuNavigation = useMemo<readonly ViewMenuToggleItem[] | undefined>(
    () =>
      formFactor.splitPaneAllowed
        ? [
            {
              id: 'docblocks-files',
              label: 'Files',
              checked: !singlePane,
              onToggle: toggleDockedFilePane,
            },
          ]
        : undefined,
    [formFactor.splitPaneAllowed, singlePane, toggleDockedFilePane],
  );
  const editorAreaRef = useRef<HTMLElement>(null);
  const [desktopToolbarWrapped, setDesktopToolbarWrapped] = useState(false);
  useEffect(() => {
    const editorArea = editorAreaRef.current;
    if (!editorArea || singlePane) {
      setDesktopToolbarWrapped(false);
      return;
    }

    const wrapWidth = hostSupports('ownsWindowChrome')
      ? DESKTOP_TOOLBAR_WRAP_WIDTH
      : WEB_TOOLBAR_WRAP_WIDTH;
    const updateWrappedState = () => {
      setDesktopToolbarWrapped(editorArea.getBoundingClientRect().width <= wrapWidth);
    };
    updateWrappedState();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWrappedState);
      return () => window.removeEventListener('resize', updateWrappedState);
    }

    const observer = new ResizeObserver(updateWrappedState);
    observer.observe(editorArea);
    return () => observer.disconnect();
  }, [singlePane]);
  // Warn about eviction only where documents actually live in the web origin.
  const showBrowserStorageWarning = hostSupports('browserOriginStorage');
  const hostEnvironment = getHostEnvironment();
  const desktopApp = hostEnvironment?.surface === 'electron';
  const appVersion = hostEnvironment
    ? `${hostEnvironment.appVersion} ${hostEnvironment.surfaceLabel}`
    : (issueReportVersion ?? 'web');
  const issueReportUrl = buildIssueReportUrl({
    reportedAt: new Date(),
    version: appVersion,
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
  });
  const [browserStoragePersistent, setBrowserStoragePersistent] = useState(false);

  // --- The shell's three notification channels -------------------------
  // Declared up here because the popstate handler below is the earliest
  // consumer; everything that talks to the user goes through one of these
  // rather than through window.alert/confirm/prompt, which block the
  // renderer, ignore the theme, and wear the browser's name.

  // Ctrl/Cmd+S is a real acknowledgement of the session revision, not an
  // optimistic toast. A failed commit remains dirty and is surfaced.
  const [saveToast, setSaveToast] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const saveToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The shell's one transient-notification channel. Everything that needs to
   * tell the user "that worked" / "that didn't" routes through here so the
   * self-dismiss timers cannot fight each other.
   */
  const showToast = useCallback((kind: 'success' | 'error', message: string) => {
    setSaveToast({ kind, message });
    if (saveToastTimerRef.current) clearTimeout(saveToastTimerRef.current);
    // Long enough to read: about 60 ms a character, from 3 to 10 seconds.
    const shownMs = Math.min(10_000, Math.max(3_000, message.length * 60));
    saveToastTimerRef.current = setTimeout(() => setSaveToast(null), shownMs);
  }, []);
  const declineAiInvitation = useCallback(() => {
    dismissAiInvitation();
    showToast('success', 'You can turn on AI any time in Settings › AI.');
  }, [dismissAiInvitation, showToast]);
  // "Opening …" while a clicked document is still loading, so a slow open
  // (a cloud file downloading first) never looks like a dead click.
  const { notice: openingNotice, track: trackOpening } = useOpeningNotice();
  // "Importing …" from the moment files are dropped or picked until the
  // import settles; the latest import owns it.
  const [importingNotice, setImportingNotice] = useState<string | null>(null);
  const importingTokenRef = useRef<object | null>(null);

  // The shell's stand-in for `window.prompt()`, which Electron's renderer does
  // not implement -- calling it there throws and the action dies silently.
  const { prompt: promptForText, promptDialog } = usePromptDialog();
  // The New document gallery, open for a folder ('' for the workspace's top).
  const [newDocumentGallery, setNewDocumentGallery] = useState<{ folder: string } | null>(null);
  // A just-created document still being named in the toolbar's title field:
  // its path, and the `# Heading` it started with, which follows the name.
  const [namingDocument, setNamingDocument] = useState<{
    path: string;
    heading: string;
    template: boolean;
  } | null>(null);
  // A just-created (or just-named) document, until its editor has the caret:
  // on the line beneath its title, or across a template's first sample line.
  const [newDocumentCaret, setNewDocumentCaret] = useState<{
    path: string;
    at: 'end' | 'sample';
    retitle: { from: string; to: string } | null;
  } | null>(null);
  const clearNewDocumentCaret = useCallback(() => setNewDocumentCaret(null), []);
  // Set while the open document is renamed after its own `# Title`, so the
  // rename leaves that title as typed instead of retitling it from the name.
  const renamingFromTitleRef = useRef(false);
  // The open document was renamed while it may still be only its `# Title`:
  // the title it takes once it reopens at `path` (see LinkedTitle).
  const [pendingRetitle, setPendingRetitle] = useState<{ path: string; title: string } | null>(
    null,
  );
  const clearPendingRetitle = useCallback(() => setPendingRetitle(null), []);
  // Keys typed between Create and the new document's editor taking focus.
  const typedWhileOpeningRef = useRef<TypedWhileOpening | null>(null);
  // What was typed after an Enter that named the document while it opened.
  const typedAfterNamingRef = useRef('');
  const takeTypedWhileOpening = useCallback((): string => {
    const buffer = typedWhileOpeningRef.current;
    typedWhileOpeningRef.current = null;
    const afterNaming = typedAfterNamingRef.current;
    typedAfterNamingRef.current = '';
    return afterNaming + (buffer ? buffer.take() : '');
  }, []);
  const cancelTypedWhileOpening = useCallback((): void => {
    typedWhileOpeningRef.current?.cancel();
    typedWhileOpeningRef.current = null;
  }, []);

  // Stand-ins for `window.confirm()` (a question) and `window.alert()` (a
  // message worth stopping for). Transient outcomes use showToast instead.
  const { confirm: confirmAction, acknowledge, confirmDialog } = useConfirmDialog();

  // The file tree asks before deleting; give it this shell's dialog so the
  // prompt matches the product rather than falling back to its native one.
  const confirmDeleteEntry = useCallback(
    (message: string) =>
      confirmAction({
        title: 'Delete',
        message,
        confirmLabel: 'Delete',
        destructive: true,
      }),
    [confirmAction],
  );

  // Browser PWA install prompt (Chromium only). The event is stashed when
  // the browser deems the app installable and spent on first use.
  const [installPromptEvent, setInstallPromptEvent] = useState<BeforeInstallPromptEvent | null>(
    null,
  );
  const panesRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  // Contain focus in whichever pane the user can actually see.
  useInert(sidebarRef, singlePane && !drawerOpen);
  useInert(editorAreaRef, drawerOpen);

  const openDrawer = useCallback(() => setMobileShowEditor(false), []);
  const closeDrawer = useCallback(() => setMobileShowEditor(true), []);
  useEdgeSwipe({
    surfaceRef: panesRef,
    drawerRef: sidebarRef,
    scrimRef,
    enabled: singlePane,
    open: drawerOpen,
    onOpen: openDrawer,
    onClose: closeDrawer,
  });
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const handleResizerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      dragStateRef.current = { startX: e.clientX, startWidth: sidebarWidth };
      e.preventDefault();
      // Disable text selection + flip the body cursor for the duration
      // of the drag so the col-resize cursor stays visible even when the
      // pointer slips off the 7px hit area. The custom cursor lives in
      // the CSS class so Windows' white-cursor preference doesn't make
      // the dragging cursor invisible against the light chrome.
      document.body.style.userSelect = 'none';
      document.body.classList.add('db-resizing-sidebar');
      let lastRaw = sidebarWidth;
      const onMove = (ev: PointerEvent) => {
        const drag = dragStateRef.current;
        if (!drag) return;
        lastRaw = drag.startWidth + (ev.clientX - drag.startX);
        if (lastRaw < SIDEBAR_COLLAPSE_THRESHOLD && sidebarRef.current) {
          // Below threshold -- preview the collapse by snapping to the
          // minimum width and covering the dimmed sidebar with a large
          // directional affordance, so the user can see they've crossed
          // into "release to collapse" territory.
          sidebarRef.current.style.width = `${SIDEBAR_WIDTH_MIN}px`;
          sidebarRef.current.classList.add('db-shell-sidebar--collapse-preview');
          return;
        }
        const clamped = Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, lastRaw));
        if (sidebarRef.current) {
          // Update the DOM directly during the drag for jank-free
          // dragging; React state syncs on release.
          sidebarRef.current.style.width = `${clamped}px`;
          sidebarRef.current.classList.remove('db-shell-sidebar--collapse-preview');
        }
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.body.style.userSelect = '';
        document.body.classList.remove('db-resizing-sidebar');
        if (sidebarRef.current) {
          sidebarRef.current.classList.remove('db-shell-sidebar--collapse-preview');
        }
        if (lastRaw < SIDEBAR_COLLAPSE_THRESHOLD) {
          // Released below threshold -- collapse to single-pane, focused on
          // the document. The persisted sidebarWidth is left alone so pinning
          // the sidebar again restores the width the user had chosen.
          updateSidebarPreference('collapsed');
          setMobileShowEditor(true);
        } else {
          const finalWidth = sidebarRef.current?.getBoundingClientRect().width;
          if (finalWidth) {
            const clamped = Math.min(
              SIDEBAR_WIDTH_MAX,
              Math.max(SIDEBAR_WIDTH_MIN, Math.round(finalWidth)),
            );
            setSidebarWidth(clamped);
            saveSidebarWidth(clamped);
          }
        }
        dragStateRef.current = null;
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    },
    [sidebarWidth, updateSidebarPreference],
  );
  const [provider, setProvider] = useState<FileSystemProvider | null>(null);
  const [workspaceStartupError, setWorkspaceStartupError] = useState<string | null>(null);
  // Startup opens (and on a first visit seeds) the workspace before adopting
  // its provider, and the provider never returns to null afterwards. Until
  // then the sidebar has nothing to show yet -- not "no workspace".
  const workspaceStarting = provider === null && workspaceStartupError === null;
  // A browser folder that startup could not reopen without asking. Startup
  // never prompts (no click has happened, so the browser either refuses or
  // parks a prompt the person may never see); it moves on and offers access
  // here instead, where the click that answers it can ask.
  const [folderAccessRequest, setFolderAccessRequest] = useState<FolderAccessRequest | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  // The type last created in this workspace becomes the next default.
  const [defaultNewFileFormat, setDefaultNewFileFormat] =
    useState<NewFileFormat>(DEFAULT_NEW_FILE_FORMAT);
  useEffect(() => {
    setDefaultNewFileFormat(loadLastNewFileFormat(activeWorkspaceId));
  }, [activeWorkspaceId]);
  const rememberNewFileFormat = useCallback(
    (format: NewFileFormat) => {
      setDefaultNewFileFormat(format);
      // Transient workspaces (a loose file, a DBK bundle) have ids that never recur.
      if (activeWorkspaceId && getTransientWorkspace(activeWorkspaceId) === null) {
        saveLastNewFileFormat(activeWorkspaceId, format);
      }
    },
    [activeWorkspaceId],
  );
  const [activeWorkspaceDescriptor, setActiveWorkspaceDescriptor] =
    useState<WorkspaceDescriptor | null>(null);
  // The descriptor follows renames; the provider's label covers the moment
  // after a switch, before the new descriptor has loaded.
  const activeWorkspaceLabel =
    activeWorkspaceDescriptor?.id === activeWorkspaceId
      ? activeWorkspaceDescriptor.name
      : provider?.label;
  // Dismissed findings are keyed by workspace as well as path, so the store is
  // rebuilt when the active workspace changes. Squisq re-reads it per render,
  // so a fresh object costs nothing. `undefined` means "use the default";
  // `null` is a host deliberately choosing session-only dismissals.
  const defaultProofingIgnoreStore = useMemo(
    () => createLocalProofingIgnoreStore(() => activeWorkspaceId),
    [activeWorkspaceId],
  );
  const effectiveProofingIgnoreStore =
    proofingIgnoreStore === undefined ? defaultProofingIgnoreStore : proofingIgnoreStore;
  useEffect(() => {
    if (!provider || getTransientWorkspace(provider.id)) return;
    const providerV2 = getFileSystemProviderV2(provider);
    return providerV2 ? retainFileSystemProvider(providerV2) : undefined;
  }, [provider]);
  // Re-fetch the descriptor whenever the active id (or its versioning
  // override) changes. `descriptorRefreshKey` is bumped after writes so
  // the resolver picks up the updated override without remounting.
  const [descriptorRefreshKey, setDescriptorRefreshKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!activeWorkspaceId) {
      setActiveWorkspaceDescriptor(null);
      return;
    }
    void getWorkspace(activeWorkspaceId).then((ws) => {
      if (!cancelled) setActiveWorkspaceDescriptor(ws);
    });
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, descriptorRefreshKey]);
  const [pinnedDocuments, setPinnedDocuments] = useState<PinnedDocument[]>(loadPinnedDocuments);
  const [pinnedDocumentAvailability, setPinnedDocumentAvailability] = useState<
    ReadonlyMap<string, PinnedDocumentAvailability>
  >(() => new Map());
  useEffect(() => {
    savePinnedDocuments(pinnedDocuments);
  }, [pinnedDocuments]);
  // Mirror the pinned list into the desktop tray so each document gets a
  // one-click shortcut. Hosts without a native menu simply do not offer this.
  useEffect(() => {
    const menu = maybeGetDocBlocksHost()?.menu;
    if (!hostSupports('pinnedDocumentMirror') || !menu) return;
    menu.setPinnedDocuments(
      pinnedDocuments.map((document) => ({
        workspaceId: document.workspaceId,
        workspaceName: document.workspaceName,
        path: document.path,
      })),
    );
  }, [pinnedDocuments]);
  const setPinnedAvailability = useCallback(
    (
      document: Pick<PinnedDocument, 'workspaceId' | 'path'>,
      availability: PinnedDocumentAvailability,
    ) => {
      const key = pinnedDocumentKey(document);
      setPinnedDocumentAvailability((current) => {
        if (current.get(key) === availability) return current;
        const next = new Map(current);
        next.set(key, availability);
        return next;
      });
    },
    [],
  );
  const pinnedDocumentItems = useMemo<PinnedDocumentListItem[]>(
    () =>
      pinnedDocuments.map((document) => ({
        ...document,
        availability: pinnedDocumentAvailability.get(pinnedDocumentKey(document)) ?? 'unknown',
      })),
    [pinnedDocumentAvailability, pinnedDocuments],
  );
  useEffect(() => {
    if (!provider || !activeWorkspaceId) return;
    const activePins = pinnedDocuments.filter(
      (document) => document.workspaceId === activeWorkspaceId,
    );
    if (activePins.length === 0) return;

    let cancelled = false;
    let scanning = false;
    let scanAgain = false;
    const scan = async (): Promise<void> => {
      if (scanning) {
        scanAgain = true;
        return;
      }
      scanning = true;
      try {
        do {
          scanAgain = false;
          await Promise.all(
            activePins.map(async (document) => {
              try {
                const exists = await providerEntryExists(provider, document.path);
                if (!cancelled) setPinnedAvailability(document, exists ? 'available' : 'missing');
              } catch {
                // Permission, quota, corruption, and I/O errors are not
                // absence. Leave a deliberately non-committal annotation.
                if (!cancelled) setPinnedAvailability(document, 'unknown');
              }
            }),
          );
        } while (scanAgain && !cancelled);
      } finally {
        scanning = false;
      }
    };

    void scan();
    const scanOnFocus = () => void scan();
    window.addEventListener('focus', scanOnFocus);

    const providerV2 = getFileSystemProviderV2(provider);
    const subscription = providerV2?.capabilities.watch
      ? providerV2.watch(
          (event) => {
            if (event.type !== 'modified') void scan();
          },
          { onError: () => undefined },
        )
      : null;
    void subscription?.ready.catch(() => undefined);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', scanOnFocus);
      void subscription?.dispose();
    };
  }, [activeWorkspaceId, pinnedDocuments, provider, setPinnedAvailability]);
  const [recoveryWorkspace, setRecoveryWorkspace] = useState<string | null>(null);
  const recoverable =
    activeWorkspaceDescriptor?.type === 'indexeddb' &&
    activeWorkspaceDescriptor.id === activeWorkspaceId;
  const sharedSnapshot =
    activeWorkspaceDescriptor?.type === 'transient' && !activeWorkspaceDescriptor.origin;
  const [transientMoveDestinations, setTransientMoveDestinations] = useState<WorkspaceDescriptor[]>(
    [],
  );
  useEffect(() => {
    if (activeWorkspaceDescriptor?.type !== 'transient') {
      setTransientMoveDestinations([]);
      return;
    }
    let cancelled = false;
    const electron = hostSupports('nativeWorkspaces');
    // A first visit via a shared link skips normal default workspace setup.
    void listWorkspaces()
      .then(async (workspaces) => {
        if (
          !electron &&
          !activeWorkspaceDescriptor.origin &&
          !workspaces.some((w) => w.type === 'indexeddb')
        ) {
          await ensureDefaultWorkspace();
          return listWorkspaces();
        }
        return workspaces;
      })
      .then((workspaces) => {
        if (cancelled) return;
        setTransientMoveDestinations(
          workspaces.filter(
            (workspace) =>
              workspace.type !== 'transient' &&
              (electron ? workspace.type === 'host-native' : workspace.type !== 'host-native'),
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setTransientMoveDestinations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceDescriptor]);

  // All git UI state/actions -- null-renders on surfaces without git.
  const nativeWorkspaceId =
    provider &&
    activeWorkspaceDescriptor?.id === activeWorkspaceId &&
    provider.id === activeWorkspaceId &&
    activeWorkspaceDescriptor.type === 'host-native'
      ? activeWorkspaceDescriptor.id
      : null;
  // A pull or branch switch rewrites files behind the editor's back: re-read
  // workspace settings and refresh catalog outputs (assigned further down).
  const workingTreeChangedRef = useRef<() => void>(() => undefined);
  const handleWorkingTreeChanged = useCallback(() => workingTreeChangedRef.current(), []);
  const git = useGit(provider, nativeWorkspaceId, resolvedTheme, handleWorkingTreeChanged);
  const gitRef = useRef(git);
  gitRef.current = git;
  const { scheduleRefresh: gitScheduleRefresh } = git;

  // Workspace-scoped settings live in the folder's `.docblocks/workspace.json`.
  // Transient workspaces (single files, DBK bundles) have no folder for them.
  const workspaceSettingsEnabled =
    provider !== null &&
    provider.id === activeWorkspaceId &&
    getTransientWorkspace(provider.id) === null;
  const workspaceSettings = useWorkspaceSettings(provider, workspaceSettingsEnabled);
  const { refresh: refreshWorkspaceSettings, save: saveWorkspaceSettings } = workspaceSettings;
  const workspaceDefaultThemeId = resolveWorkspaceDefaultThemeId(workspaceSettings.settings);
  const workspaceDefaultThemeRef = useRef(workspaceDefaultThemeId);
  workspaceDefaultThemeRef.current = workspaceDefaultThemeId;
  const workspaceSettingsRef = useRef(workspaceSettings.settings);
  workspaceSettingsRef.current = workspaceSettings.settings;
  // Read at render time, so a regenerated page always uses the current defaults.
  const outsideInRenderRef = useRef<OutsideInRenderOptions>({
    defaultThemeId: () => workspaceDefaultThemeRef.current,
    defaultOutputTemplate: (format) =>
      resolveWorkspaceOutputTemplate(workspaceSettingsRef.current, format),
    siteUrl: () => resolveWorkspaceSiteUrl(workspaceSettingsRef.current),
  });
  const workspaceOutputs = useWorkspaceOutputs(
    provider,
    workspaceSettingsEnabled ? activeWorkspaceId : null,
    workspaceSettings.settings,
    workspaceSettingsEnabled,
  );
  const workspaceOutputsSchedulerRef = useRef(workspaceOutputs.scheduler);
  workspaceOutputsSchedulerRef.current = workspaceOutputs.scheduler;
  // The one shared listing of the workspace's documents. Workspace-wide
  // discovery (link picker, quick-open, search) reads it instead of walking.
  const [searchIndexChoices, setSearchIndexChoices] = useState(loadSearchIndexChoices);
  const keepSearchIndex = keepsSearchIndex(searchIndexChoices, activeWorkspaceId);
  // A loose file or an opened bundle is gone next launch; keep nothing for it.
  const transientWorkspace =
    activeWorkspaceId !== null && getTransientWorkspace(activeWorkspaceId) !== null;
  const workspaceIndex = useWorkspaceIndex(provider, activeWorkspaceId, workspaceIndexMode, {
    worker: workspaceIndexWorker,
    embedder: workspaceEmbedder,
    semanticEnabled: semanticSearchEnabled,
    persist: !transientWorkspace && keepSearchIndex,
  });
  const discardWorkspaceIndex = workspaceIndex.discard;
  const handleKeepSearchIndexChange = useCallback(
    (keep: boolean) => {
      if (!activeWorkspaceId) return;
      setSearchIndexChoices((current) => {
        const next = { ...current, [activeWorkspaceId]: keep };
        saveSearchIndexChoices(next);
        return next;
      });
      // Off: the reopened index deletes the stored copy and stays in memory.
      if (!keep) discardWorkspaceIndex();
    },
    [activeWorkspaceId, discardWorkspaceIndex],
  );
  const workspaceIndexRef = useRef(workspaceIndex.index);
  workspaceIndexRef.current = workspaceIndex.index;
  // The person's say over whether AI requests may carry this workspace's
  // notes. Ask's tools need only this; passages found by meaning also need
  // that search.
  const workspaceAiAllowed = workspaceGroundingEnabled(
    groundingChoices,
    activeWorkspaceId,
    aiProviderRemote,
  );
  const workspaceGrounding = semanticSearchAvailable && semanticSearchEnabled && workspaceAiAllowed;
  const handleWorkspaceGroundingChange = useCallback(
    (enabled: boolean) => {
      if (!activeWorkspaceId) return;
      setGroundingChoices((current) => {
        const next = { ...current, [activeWorkspaceId]: enabled };
        saveWorkspaceGroundingChoices(next);
        return next;
      });
    },
    [activeWorkspaceId],
  );
  /**
   * Something in `workspaceId` changed; refresh that workspace's catalog
   * outputs and index. Every durable commit and tree mutation funnels here.
   */
  const notifyWorkspaceChanged = useCallback(
    (workspaceId: string | null | undefined, path?: string) => {
      const scheduler = workspaceOutputsSchedulerRef.current;
      if (scheduler && workspaceId && scheduler.workspaceId === workspaceId) scheduler.notify(path);
      const index = workspaceIndexRef.current;
      if (index && workspaceId && index.workspaceId === workspaceId) {
        if (path) index.invalidate(path);
        else index.refresh({ force: true });
      }
    },
    [],
  );
  workingTreeChangedRef.current = () => {
    refreshWorkspaceSettings();
    workspaceOutputsSchedulerRef.current?.notify();
    workspaceIndexRef.current?.refresh({ force: true });
  };

  const [workspaceSettingsOpen, setWorkspaceSettingsOpen] = useState(false);
  const [versioningPreference, setVersioningPreference] =
    useState<VersioningPreference>(loadVersioningPreference);
  const handleVersioningPreferenceChange = useCallback((pref: VersioningPreference) => {
    setVersioningPreference(pref);
    saveVersioningPreference(pref);
  }, []);
  const effectiveVersioning =
    allowVersioning &&
    resolveVersioningEnabled(
      activeWorkspaceDescriptor,
      versioningPreference,
      workspaceSettings.settings,
    );
  const workspaceVersionKeep = workspaceSettings.settings?.versionHistory?.keep;
  const effectivePrunePolicy = useMemo<PrunePolicy | undefined>(
    () =>
      workspaceVersionKeep !== undefined
        ? { type: 'keep-last-n', n: workspaceVersionKeep }
        : versioningPrunePolicy,
    [versioningPrunePolicy, workspaceVersionKeep],
  );

  const handleOpenWorkspaceSettings = useCallback(() => {
    if (!activeWorkspaceDescriptor) return;
    setWorkspaceSettingsOpen(true);
  }, [activeWorkspaceDescriptor]);

  const handleSaveWorkspaceSettings = useCallback(
    async (patch: WorkspaceSettingsPatch) => {
      const descriptor = activeWorkspaceDescriptor;
      if (!isEmptyWorkspaceSettingsPatch(patch)) await saveWorkspaceSettings(patch);
      // The file now owns the per-workspace version-history choice. Drop the
      // older browser-local copy so the two can never disagree.
      if (descriptor && descriptor.versioningOverride !== undefined) {
        const moved: WorkspaceDescriptor = { ...descriptor };
        delete moved.versioningOverride;
        await saveWorkspace(moved);
        setDescriptorRefreshKey((k) => k + 1);
      }
    },
    [activeWorkspaceDescriptor, saveWorkspaceSettings],
  );
  const handleRegenerateWorkspaceOutputs = useCallback(() => {
    void workspaceOutputsSchedulerRef.current?.regenerate({ force: true });
  }, []);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  /** Saved Ask chats in the open workspace: the model's words, never passages. */
  const chatPathsRef = useRef<() => Set<string>>(() => new Set());
  // Read at request time: the open workspace's index, minus the open note and saved chats.
  workspaceGroundingRef.current = async (request) => {
    if (!workspaceGrounding || !activeWorkspaceId || !request.knowledgeQuery) return [];
    const exclude = chatPathsRef.current();
    if (selectedFile) exclude.add(selectedFile).add(selectedFile.replace(/^\/+/u, ''));
    return findWorkspacePassages(workspaceIndex.index, activeWorkspaceId, request.knowledgeQuery, {
      ...(exclude.size > 0 ? { exclude } : {}),
    });
  };
  const selectedFileRef = useRef(selectedFile);
  selectedFileRef.current = selectedFile;
  const [selectedSourceFile, setSelectedSourceFile] = useState<string | null>(null);
  const [selectedOutsideIn, setSelectedOutsideIn] = useState<OutsideInLayout | null>(null);
  const [selectedOutsideInEditingEnabled, setSelectedOutsideInEditingEnabled] = useState(false);
  const [selectedImage, setSelectedImage] = useState<EditableShellDocument['image']>(undefined);
  const [selectedManagedOutput, setSelectedManagedOutput] =
    useState<EditableShellDocument['managedOutput']>(undefined);
  const [pageTemplateWarning, setPageTemplateWarning] = useState<PageTemplateWarning | null>(null);
  // Squisq's find bar is controlled here so Ctrl/Cmd+F, the toolbar button and
  // the desktop Edit menu all drive one state. Each document starts closed,
  // except one opened from a workspace search result: Find opens on that hit.
  const [findMode, setFindMode] = useState(false);
  const findModeRef = useRef(findMode);
  findModeRef.current = findMode;
  const [searchFind, setSearchFind] = useState<{
    readonly path: string;
    readonly request: FindRequest;
  } | null>(null);
  const searchFindRef = useRef(searchFind);
  searchFindRef.current = searchFind;
  useEffect(() => {
    const pending = searchFindRef.current;
    if (pending !== null && selectedFile !== null && sameProviderPath(pending.path, selectedFile)) {
      setFindMode(true);
      return;
    }
    setFindMode(false);
    setSearchFind(null);
  }, [selectedFile]);
  // Closing Find ends a search hit's request, so reopening it starts fresh.
  const handleFindModeChange = useCallback((active: boolean) => {
    setFindMode(active);
    if (!active) setSearchFind(null);
  }, []);
  const editorFindRequest = useMemo(
    () =>
      searchFind !== null &&
      selectedFile !== null &&
      sameProviderPath(searchFind.path, selectedFile)
        ? searchFind.request
        : null,
    [searchFind, selectedFile],
  );
  // Squisq's phone-width outline and previews sheet, held here so it closes
  // with the document, and when the drawer covers it: left open underneath,
  // it would take the next Back press meant for the drawer.
  const [navigationSheet, setNavigationSheet] = useState<NavigationSheetPanel | null>(null);
  useEffect(() => {
    setNavigationSheet(null);
  }, [selectedFile]);
  useEffect(() => {
    if (drawerOpen) setNavigationSheet(null);
  }, [drawerOpen]);
  const openFind = useCallback(() => {
    if (!findModeRef.current) {
      setFindMode(true);
      return;
    }
    focusFindInput(document.querySelector('.db-shell-editor-area') ?? document);
  }, []);
  const findShortcut = useMemo(findShortcutLabel, []);
  const searchShortcut = useMemo(() => shortcutLabel('workspace-search', isApplePlatform()), []);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const openKeyboardShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const [quickOpenFocusRequest, setQuickOpenFocusRequest] = useState(0);
  // The sidebar shows the file tree or workspace search; the search panel
  // mounts on first use and then stays mounted so it keeps its results.
  const [sidebarView, setSidebarView] = useState<'files' | 'search'>('files');
  const [searchMounted, setSearchMounted] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  // The query, shared by the search pane and Home's search box.
  const [searchTextStore] = useState(createSearchTextStore);
  // Search covers every workspace on the device, or only the open one.
  const [searchAllWorkspaces, setSearchAllWorkspaces] = useState(loadSearchAllWorkspaces);
  const handleSearchAllWorkspacesChange = useCallback((all: boolean) => {
    setSearchAllWorkspaces(all);
    saveSearchAllWorkspaces(all);
  }, []);
  // Every way of opening a document (explorer, quick-open, pins, links, restore)
  // ends in `selectedFile`, so recency and index priority follow it here.
  useEffect(() => {
    if (!activeWorkspaceId || !selectedFile) return;
    if (getTransientWorkspace(activeWorkspaceId) === null) {
      recordRecentDocument(activeWorkspaceId, selectedFile);
    }
    workspaceIndex.index?.prioritize([selectedFile]);
  }, [activeWorkspaceId, selectedFile, workspaceIndex.index]);
  const editorViewPreferences = useMemo(() => {
    const layoutMode = defaultOutsideInLayoutMode(selectedOutsideIn);
    return layoutMode && viewPreferences.layoutMode === undefined
      ? { ...viewPreferences, layoutMode }
      : viewPreferences;
  }, [selectedOutsideIn, viewPreferences]);
  const adoptSelectedDocument = useCallback((document: EditableShellDocument | null) => {
    setSelectedFile(document?.displayPath ?? null);
    setSelectedSourceFile(document?.sourcePath ?? null);
    setSelectedOutsideIn(document?.outsideIn ?? null);
    setSelectedOutsideInEditingEnabled(document?.outsideInEditingEnabled ?? false);
    setSelectedImage(document?.image);
    setSelectedManagedOutput(document?.managedOutput);
    setPageTemplateWarning(
      document?.outsideIn
        ? pageTemplateWarningFor(document.outsideIn.targetPath, document.renderBlocked)
        : null,
    );
  }, []);
  const adoptRegularDocument = useCallback((path: string | null) => {
    setPageTemplateWarning(null);
    if (path === null) {
      setSelectedFile(null);
      setSelectedSourceFile(null);
      setSelectedOutsideIn(null);
      setSelectedOutsideInEditingEnabled(false);
      setSelectedImage(undefined);
      setSelectedManagedOutput(undefined);
      return;
    }
    setSelectedFile(path);
    setSelectedSourceFile(path);
    setSelectedOutsideIn(null);
    setSelectedOutsideInEditingEnabled(false);
    setSelectedImage(undefined);
    setSelectedManagedOutput(undefined);
  }, []);
  const selectedImageUrl = useMemo(() => {
    if (!selectedImage || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return undefined;
    }
    return URL.createObjectURL(new Blob([selectedImage.data], { type: selectedImage.mimeType }));
  }, [selectedImage]);
  useEffect(
    () => () => {
      if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
    },
    [selectedImageUrl],
  );
  useDocumentTitle(selectedFile, homeDocumentTitle, homeDocumentPath);
  const exportDestinationAdapter = useMemo<ExportDestinationAdapter | undefined>(() => {
    if (!selectedFile) return undefined;
    const exports = maybeGetDocBlocksHost()?.exports;
    // `exportRememberedTargets` rather than `exportDestinations`: this adapter
    // re-resolves a remembered destination, which a host offering only a plain
    // `save` (a share sheet, say) cannot do.
    if (hostSupports('exportRememberedTargets') && exports?.resolveTarget && exports.pickTarget) {
      if (activeWorkspaceId) {
        const documentId = JSON.stringify([activeWorkspaceId, selectedFile]);
        const resolveTarget = exports.resolveTarget.bind(exports);
        const pickTarget = exports.pickTarget.bind(exports);
        return {
          resolveTarget: (filename) => resolveTarget(documentId, filename),
          pickTarget: (filename, currentTarget) =>
            pickTarget(documentId, filename, currentTarget?.grantId ?? null),
          saveBlob: (blob, filename, target) =>
            saveBlobToHost(exports, documentId, blob, filename, target?.grantId ?? null),
          ...(hostSupports('openSavedExports') && exports.openSaved
            ? {
                openSaved: async (target: { grantId: string | null }) => {
                  if (!target.grantId) throw new Error('The saved export has no native target.');
                  await exports.openSaved!(documentId, target.grantId);
                },
              }
            : {}),
        };
      }
    }
    if (hostSupports('exportDestinations') && exports && activeWorkspaceId) {
      const documentId = JSON.stringify([activeWorkspaceId, selectedFile]);
      return {
        showDestination: false,
        resolveTarget: async (filename) => ({ grantId: null, displayPath: filename }),
        pickTarget: async (filename) => ({ grantId: null, displayPath: filename }),
        saveBlob: (blob, filename) => saveBlobToHost(exports, documentId, blob, filename, null),
        ...(exports.share
          ? {
              shareBlob: async (blob: Blob, filename: string) =>
                exports.share!(filename, await blob.arrayBuffer()),
            }
          : {}),
      };
    }
    return createBrowserSaveAsAdapter();
  }, [activeWorkspaceId, selectedFile]);
  // Cover and Dashboard images travel the same host destination flow, so one
  // adapter serves both of Squisq's rendered-image save hooks.
  const saveRenderedImageOutput = useMemo(
    () =>
      hostSupports('exportDestinations') && exportDestinationAdapter
        ? createImageSaveOutput(exportDestinationAdapter)
        : undefined,
    [exportDestinationAdapter],
  );
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [folderEntries, setFolderEntries] = useState<FileSystemEntry[]>([]);
  /** Home or Tasks, when one of the shell's own pages is showing instead of a document. */
  const [shellPage, setShellPage] = useState<Exclude<ShellRoute, { kind: 'folder' }> | null>(null);
  /** A page route waiting for its workspace to finish opening (startup, Back, Forward). */
  const [pendingShellRoute, setPendingShellRoute] = useState<ShellPageLocation | null>(null);
  // Opening a document or a folder replaces whichever page was showing.
  useEffect(() => {
    if (selectedFile !== null || selectedFolder !== null) setShellPage(null);
  }, [selectedFile, selectedFolder]);
  const hiddenOutputPaths = useMemo(
    () => hiddenCatalogOutputPaths(workspaceSettings.settings, workspaceOutputs.status.result),
    [workspaceSettings.settings, workspaceOutputs.status.result],
  );
  const visibleFolderEntries = useMemo(
    () => filterVisibleFileEntries(folderEntries, hiddenOutputPaths),
    [folderEntries, hiddenOutputPaths],
  );
  const documentSession = useDocumentSessionController(500);
  // The session publishes a snapshot per keystroke. The shell renders its
  // state (which document, saved or not, what failed), never its text, so it
  // subscribes to that alone; see session-view.ts.
  const documentSnapshot = useDocumentSessionValue(
    documentSession,
    selectShellSessionView,
    sameShellSessionView,
  );
  // The session snapshot is the sole owner of document content and edit
  // identity. React retains only presentation state (path/folder/view).
  // Frontmatter-derived editor state re-reads only when the frontmatter changes.
  const editorFrontmatter = useDocumentSessionValue(documentSession, selectFrontmatterBlock);
  const [selectedHtmlOutput, setSelectedHtmlOutput] = useState<OutsideInHtmlOutput | null>(null);
  useEffect(() => {
    if (selectedOutsideIn?.format !== 'html') {
      setSelectedHtmlOutput(null);
      return;
    }
    let current = true;
    void readOutsideInHtmlOutput(editorFrontmatter).then((output) => {
      if (current) setSelectedHtmlOutput(output);
    });
    return () => {
      current = false;
    };
  }, [selectedOutsideIn, editorFrontmatter]);
  // Document settings offers a Page template field for Web pages that render
  // through templates: editable static pages, and imported ones that predate
  // the static/interactive choice. Interactive pages run the player instead.
  const workspaceDefaultTemplate = resolveWorkspaceOutputTemplate(
    workspaceSettings.settings,
    'html',
  );
  const listWorkspacePageTemplates = useCallback(
    async (): Promise<readonly string[]> => (provider ? findPageTemplates(provider) : []),
    [provider],
  );
  const pageTemplates = useMemo<PageTemplateOption | null>(() => {
    if (
      !provider ||
      selectedOutsideIn?.format !== 'html' ||
      !selectedOutsideInEditingEnabled ||
      selectedHtmlOutput === 'interactive'
    ) {
      return null;
    }
    return {
      listTemplates: async () =>
        (await listWorkspacePageTemplates()).map((path) => ({ value: `/${path}`, label: path })),
      ...(workspaceDefaultTemplate
        ? { defaultLabel: `Workspace default (${workspaceDefaultTemplate})` }
        : {}),
    };
  }, [
    provider,
    listWorkspacePageTemplates,
    selectedOutsideIn,
    selectedOutsideInEditingEnabled,
    selectedHtmlOutput,
    workspaceDefaultTemplate,
  ]);
  const editorSessionScope = useMemo<DocumentSessionEditScope | null>(
    () =>
      documentSnapshot.targetKey && !documentSnapshot.frozen
        ? {
            targetKey: documentSnapshot.targetKey,
            generation: documentSnapshot.generation,
          }
        : null,
    [documentSnapshot.frozen, documentSnapshot.generation, documentSnapshot.targetKey],
  );
  // The session publishes a new generation through useSyncExternalStore, which
  // React renders in a microtask -- a few microtasks before the navigation that
  // caused it adopts the new path and view. Keying Squisq on that raw
  // generation mounted a throwaway editor under the previous document's path,
  // then a second one once the path caught up; a tap or keystroke landing on
  // the first was lost and the caret restarted at the top of the document.
  // Mirrored through ordinary state, the generation lands in the same render
  // as the adoption, and the editor stays unmounted until the two agree.
  const [editorGeneration, setEditorGeneration] = useState(documentSnapshot.generation);
  useEffect(() => {
    const sync = () => setEditorGeneration(documentSession.getSnapshot().generation);
    const unsubscribe = documentSession.subscribe(sync);
    sync();
    return () => {
      unsubscribe();
    };
  }, [documentSession]);
  const editorGenerationSettled = editorGeneration === documentSnapshot.generation;
  useEffect(() => {
    setOutsideInPdfWorker(pdfWorkerSrc);
  }, [pdfWorkerSrc]);
  const editorKey = String(editorGeneration);
  const editorPlaceholder = useMemo(() => {
    // Keep the selection scoped to the same generation that remounts Squisq.
    void editorKey;
    return pickEmptyDocumentPrompt();
  }, [editorKey]);
  const [explorerKey, setExplorerKey] = useState(0);
  /** The mounted explorer, so the toolbar's title field renames through it. */
  const explorerRef = useRef<FileExplorerHandle>(null);
  // Over providers that cannot watch (IndexedDB, File System Access), catalog
  // writes are invisible until something re-reads: the explorer for a newly
  // created file, and the workspace index (quick open's only route to the
  // catalog page, which the explorer hides) for every write.
  const workspaceOutputsResult = workspaceOutputs.status.result;
  useEffect(() => {
    if (!workspaceOutputsResult) return;
    if (provider && getFileSystemProviderV2(provider)?.capabilities.watch) return;
    for (const output of workspaceOutputsResult.outputs) {
      if (output.status === 'written') workspaceIndexRef.current?.invalidate(output.path);
    }
    if (workspaceOutputsResult.outputs.some((output) => output.created)) {
      setExplorerKey((key) => key + 1);
    }
  }, [provider, workspaceOutputsResult]);
  const [fileExplorerSortMode, setFileExplorerSortMode] =
    useState<FileExplorerSortMode>(loadFileExplorerSortMode);
  const handleFileExplorerSortModeChange = useCallback((mode: FileExplorerSortMode) => {
    setFileExplorerSortMode(mode);
    saveFileExplorerSortMode(mode);
  }, []);
  const [initialView, setInitialView] = useState<EditorView>('wysiwyg');
  const [initialSharedMode, setInitialSharedMode] = useState<SharedDocumentMode | null>(null);
  // First-run gateway over the welcome document's Play view.
  const [showWelcomeGateway, setShowWelcomeGateway] = useState(false);
  // Two-pane first run: the welcome screen covers the editor area while the
  // welcome document mounts in Write beneath it. Single-pane covers the whole
  // app instead, so both panes go inert.
  const welcomeScreenShown = showWelcomeGateway && !singlePane;
  const compactWelcomeShown = showWelcomeGateway && singlePane;
  const welcomeCoveredRef = useRef<HTMLDivElement>(null);
  useInert(welcomeCoveredRef, welcomeScreenShown);
  useInert(panesRef, compactWelcomeShown);
  /** Hide the welcome gateway and never show it again. Safe to call from
   *  paths where it may not be showing -- only persists when it was. */
  const closeWelcomeGateway = useCallback(() => {
    setShowWelcomeGateway((showing) => {
      if (showing) markWelcomeGatewayDismissed();
      return false;
    });
  }, []);
  const [aiPanel, setAiPanel] = useState<AiPanel | null>(null);
  // The embedding model is unloaded between uses; bring it back as a search by meaning nears.
  useWarmEmbedder(
    semanticSearchEnabled ? workspaceEmbedder : null,
    (searchMounted && sidebarView === 'search') || aiPanel !== null || shellPage?.kind === 'ask',
  );
  const navigationRequestRef = useRef(0);
  const workspaceAuthorityBarrier = useMemo(() => new WorkspaceAuthorityBarrier(), []);
  const preparedCloseRequestRef = useRef<string | null>(null);
  const pendingDbkConflictsRef = useRef(new Map<string, PendingDbkConflict>());

  /** Every durable document commit in a folder workspace funnels through here. */
  const afterWorkspaceCommit = useCallback(
    (workspaceId: string, path: string) => {
      gitScheduleRefresh();
      notifyWorkspaceChanged(workspaceId, path);
    },
    [gitScheduleRefresh, notifyWorkspaceChanged],
  );

  // A PNG, JPEG, or WebP in a folder workspace opens in Squisq's layered image
  // editor, outside-in: the picture stays the file, its layers live in the
  // hidden `<name.ext>_files/` companion, and saving or leaving writes the
  // flattened picture back. Loose files and opened bundles have no folder to
  // keep layers in, and other formats cannot be saved back, so they open in
  // the viewer.
  const selectedImageEditable =
    selectedImage !== undefined &&
    selectedFile !== null &&
    provider !== null &&
    activeWorkspaceId !== null &&
    getTransientWorkspace(activeWorkspaceId) === null &&
    isEditableImagePath(selectedFile);
  const imageEditorContainer = useMemo(
    () =>
      selectedImageEditable && provider && selectedFile
        ? new FileSystemContentContainer(provider, imageEditCompanionPath(selectedFile))
        : undefined,
    [provider, selectedFile, selectedImageEditable],
  );
  const handleImageWriteBack = useMemo(() => {
    if (!selectedImageEditable || !provider || !selectedFile || !activeWorkspaceId) {
      return undefined;
    }
    const path = selectedFile;
    const workspaceId = activeWorkspaceId;
    return createImageWriteBack({
      provider,
      path,
      onWritten: (data, mimeType) => {
        afterWorkspaceCommit(workspaceId, path);
        // Keep the open picture current, so the editor (were it to remount)
        // checks its layers against what is on disk now. A leave that lands
        // after another file opened must not replace that file's picture.
        if (selectedFileRef.current === path) setSelectedImage({ data, mimeType });
      },
      onLeaveFailed: (message) => showToast('error', message),
    });
  }, [
    activeWorkspaceId,
    afterWorkspaceCommit,
    provider,
    selectedFile,
    selectedImageEditable,
    showToast,
  ]);

  // Saving a page template regenerates the pages generated through it, one
  // pass at a time; saves during a pass coalesce into one more pass after it.
  const templatePagesRef = useRef<{
    running: boolean;
    next: { provider: FileSystemProvider; workspaceId: string; path: string } | null;
  }>({ running: false, next: null });
  const afterTemplateCommit = useCallback(
    async (fsProvider: FileSystemProvider, workspaceId: string, path: string, html: string) => {
      const engine = await loadPageTemplateEngine();
      const inspection = engine?.inspectHtmlPageTemplate(html);
      // A template mid-edit (an unclosed slot) waits for a save that is usable.
      if (!inspection?.isTemplate || inspection.errors.length > 0) return;
      const state = templatePagesRef.current;
      state.next = { provider: fsProvider, workspaceId, path };
      if (state.running) return;
      state.running = true;
      try {
        while (state.next) {
          const job = state.next;
          state.next = null;
          const result = await rerenderPagesUsingTemplate(
            job.provider,
            job.path,
            outsideInRenderRef.current,
          );
          for (const page of result.updated) afterWorkspaceCommit(job.workspaceId, page);
          setPageTemplateWarning((current) =>
            clearRegeneratedPageTemplateWarning(current, result.updated),
          );
          const [first] = result.failed;
          if (first) {
            showToast(
              'error',
              result.failed.length === 1
                ? `${basenameOf(first.path)} wasn’t updated from its page template: ${first.message}`
                : `${result.failed.length} pages weren’t updated from their page template. ${basenameOf(first.path)}: ${first.message}`,
            );
          }
        }
      } catch (error: unknown) {
        showToast(
          'error',
          `Pages using ${basenameOf(path)} weren’t updated: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        state.running = false;
      }
    },
    [afterWorkspaceCommit, showToast],
  );

  const createDocumentTarget = useCallback(
    (
      fsProvider: FileSystemProvider,
      workspaceId: string,
      filePath: string,
      outsideIn: OutsideInLayout | null = null,
    ): DocumentCommitTarget => {
      if (outsideIn) {
        return createOutsideInDocumentTarget(
          fsProvider,
          outsideIn,
          (renderBlocked) => {
            afterWorkspaceCommit(workspaceId, outsideIn.targetPath);
            setPageTemplateWarning((current) =>
              nextPageTemplateWarning(current, outsideIn.targetPath, renderBlocked),
            );
          },
          outsideInRenderRef.current,
        );
      }
      const transient = getTransientWorkspace(workspaceId);
      const baseTarget = createFileSystemDocumentTarget(fsProvider, filePath);

      const originKind = transient?.descriptor.origin?.kind;
      const needsExternalResources = originKind === 'loose-file' || originKind === 'dbk';
      if (
        !transient?.descriptor.origin ||
        (needsExternalResources && !hostSupports('externalResources'))
      ) {
        return {
          key: baseTarget.key,
          // Lets the session combine separate edits and set unsaved text aside.
          ...(baseTarget.park ? { park: baseTarget.park } : {}),
          async commit(request) {
            await assertNotGeneratedCatalog(fsProvider, filePath);
            const result = await baseTarget.commit(request);
            afterWorkspaceCommit(workspaceId, filePath);
            if (/\.html?$/i.test(filePath)) {
              void afterTemplateCommit(fsProvider, workspaceId, filePath, request.content);
            }
            return result;
          },
        };
      }

      const origin = transient.descriptor.origin;

      if (origin.kind === 'web-file' || origin.kind === 'web-dbk') {
        // Launched-file origins (installed web app, File Handling API):
        // read and write through the FileSystemFileHandle instead of the
        // Electron host bridge, with the same optimistic external-change
        // detection as the host-backed paths below.
        const webOrigin = origin;
        const transientProvider = transient.provider;
        return {
          key: baseTarget.key,
          async commit(request) {
            // Saves run on their own (autosave, a key press mid-typing), inside
            // the session's one-at-a-time queue: a prompt here could park every
            // later save. Check only; the save-failure notice asks from a click.
            const access = await queryHandlePermission(webOrigin.handle, 'readwrite');
            if (access !== 'granted' && access !== 'unsupported') {
              throw new FsError(
                'permission-denied',
                `DocBlocks needs permission to save “${webOrigin.name}”.`,
                { operation: 'write', path: filePath },
              );
            }
            if (webOrigin.kind === 'web-file') {
              const current = await (await webOrigin.handle.getFile()).text();
              if (
                request.persistedContent !== null &&
                current !== request.persistedContent &&
                current !== request.content
              ) {
                pendingDbkConflictsRef.current.delete(baseTarget.key);
                await writeProviderText(fsProvider, filePath, current);
                throw new DocumentCommitConflictError(
                  'The original file changed outside DocBlocks.',
                  current,
                  null,
                );
              }
              const writable = await webOrigin.handle.createWritable();
              await writable.write(request.content);
              await writable.close();
              await baseTarget.commit(request);
              pendingDbkConflictsRef.current.delete(baseTarget.key);
              gitScheduleRefresh();
              return {};
            }
            // web-dbk: package the in-memory workspace into a zip and write
            // it back through the handle, guarded by a SHA-256
            // compare-and-swap that mirrors the Electron dbk path.
            const [{ MemoryContentContainer }, { containerToZip }] = await Promise.all([
              import('@bendyline/squisq/storage'),
              import('@bendyline/squisq-formats/container'),
            ]);
            const currentBytes = await (await webOrigin.handle.getFile()).arrayBuffer();
            const currentVersion = await sha256Hex(currentBytes);
            if (webOrigin.version !== null && currentVersion !== webOrigin.version) {
              if (!isMemoryWorkspaceProvider(transientProvider)) {
                throw new Error('A transient DBK workspace must use in-memory storage.');
              }
              const snapshot = await decodeDbkWorkspace(currentBytes, {
                targetDocumentPath: filePath,
              });
              // Keep both branches intact until the user chooses -- same
              // semantics as the Electron dbk conflict staging below.
              pendingDbkConflictsRef.current.set(baseTarget.key, {
                provider: transientProvider,
                snapshot,
              });
              webOrigin.version = currentVersion;
              throw new DocumentCommitConflictError(
                'The original DocBlocks bundle changed outside DocBlocks.',
                snapshot.documentContent,
                currentVersion,
              );
            }
            const container = new MemoryContentContainer();
            await copyProviderToContainer(transientProvider, container, '');
            await container.writeFile(
              filePath.replace(/^\/+/, ''),
              new TextEncoder().encode(request.content),
            );
            const blob = await containerToZip(container);
            const bytes = await blob.arrayBuffer();
            const writable = await webOrigin.handle.createWritable();
            await writable.write(bytes);
            await writable.close();
            webOrigin.version = await sha256Hex(bytes);
            // The transient provider intentionally retained the complete
            // local branch while external bundle B was staged for conflict
            // resolution. Once bundle C is committed to the origin, advance
            // that internal markdown baseline unconditionally; comparing its
            // old A content against request.persistedContent B would report a
            // false second conflict after the durable write already succeeded.
            await writeProviderText(fsProvider, filePath, request.content);
            pendingDbkConflictsRef.current.delete(baseTarget.key);
            gitScheduleRefresh();
            return { version: webOrigin.version };
          },
        };
      }

      return {
        key: baseTarget.key,
        async commit(request) {
          const host = getDocBlocksHost();
          // This target only exists for an OS-delivered file, which requires
          // the external-resource bridge in the first place.
          if (!host.external) throw new Error('The host does not expose external resources.');
          if (origin.kind === 'loose-file') {
            const result = await host.external.commitText(
              origin.resourceId,
              request.content,
              request.persistedContent,
            );
            if (result.status === 'conflict') {
              pendingDbkConflictsRef.current.delete(baseTarget.key);
              if (result.content === null) await removeProviderEntry(fsProvider, filePath);
              else await writeProviderText(fsProvider, filePath, result.content);
              throw new DocumentCommitConflictError(
                'The original file changed outside DocBlocks.',
                result.content,
                result.version,
              );
            }
            await baseTarget.commit(request);
            pendingDbkConflictsRef.current.delete(baseTarget.key);
            gitScheduleRefresh();
            return { version: result.version };
          } else {
            const [{ MemoryContentContainer }, { containerToZip }] = await Promise.all([
              import('@bendyline/squisq/storage'),
              import('@bendyline/squisq-formats/container'),
            ]);
            const container = new MemoryContentContainer();
            await copyProviderToContainer(transient.provider, container, '');
            await container.writeFile(
              filePath.replace(/^\/+/, ''),
              new TextEncoder().encode(request.content),
            );
            const blob = await containerToZip(container);
            const result = await host.external.commitBinary(
              origin.resourceId,
              await blob.arrayBuffer(),
              origin.version,
            );
            if (result.status === 'conflict') {
              let externalContent: string | null = null;
              if (result.data) {
                if (!isMemoryWorkspaceProvider(transient.provider)) {
                  throw new Error('A transient DBK workspace must use in-memory storage.');
                }
                const snapshot = await decodeDbkWorkspace(result.data, {
                  targetDocumentPath: filePath,
                });
                externalContent = snapshot.documentContent;
                // Keep both branches intact until the user chooses. Reload
                // replaces the whole tree; Keep mine packages this untouched
                // local provider against the newly observed bundle version.
                pendingDbkConflictsRef.current.set(baseTarget.key, {
                  provider: transient.provider,
                  snapshot,
                });
              } else {
                pendingDbkConflictsRef.current.delete(baseTarget.key);
              }
              // Advance the optimistic origin only after the external bundle
              // has been completely staged. A parse/read failure must retry
              // against the old version rather than silently authorize an
              // overwrite of data we could not reconcile.
              origin.version = result.version;
              throw new DocumentCommitConflictError(
                'The original DocBlocks bundle changed outside DocBlocks.',
                externalContent,
                result.version,
              );
            }
            origin.version = result.version;
            // As with web-dbk above, the in-memory provider still represents
            // the preserved local branch rather than the external conflict
            // baseline. The origin commit is the conditional authority check;
            // now make the internal document agree with that acknowledged C
            // bundle without re-comparing A against B.
            await writeProviderText(fsProvider, filePath, request.content);
            pendingDbkConflictsRef.current.delete(baseTarget.key);
            gitScheduleRefresh();
            return { version: result.version };
          }
        },
      };
    },
    [afterTemplateCommit, afterWorkspaceCommit, gitScheduleRefresh],
  );

  /**
   * Per-file media container: for `notes.md`, images live in
   * `notes_files/` next to the markdown. Created lazily on first write,
   * picked up automatically if it already exists. Set up by the effect
   * below whenever the selected file (or backing provider) changes.
   */
  const mediaContainerRef = useRef<ContentContainer | null>(null);
  const [mediaProvider, setMediaProvider] = useState<MediaProvider | null>(null);
  /** The provider, file and outside-in layout `mediaProvider` was built for. */
  const [mediaProviderScope, setMediaProviderScope] = useState<{
    provider: FileSystemProvider;
    file: string;
    outsideIn: OutsideInLayout | null;
  } | null>(null);
  // `mediaProvider` is rebuilt by an effect, so for one render after a
  // provider or file switch it still belongs to the previous one. An editor
  // mounted then lists media through a provider the switch is disposing
  // ("Filesystem provider is disposed" on opening a share link).
  const mediaProviderCurrent =
    mediaProviderScope !== null &&
    mediaProviderScope.provider === provider &&
    mediaProviderScope.file === selectedFile &&
    mediaProviderScope.outsideIn === selectedOutsideIn;
  const [mediaEpoch, setMediaEpoch] = useState(0);
  /**
   * Per-document container scoped to `<basename>_files/`. This is what
   * the editor uses for version history (`.versions/` lives here) and
   * for audio mapping (MP3 / timing.json discovery). Distinct from
   * `mediaContainerRef` which is scoped to the parent directory so the
   * media provider can write `notes_files/image.png` paths that stay
   * portable in the markdown.
   */
  const versionsContainerRef = useRef<ContentContainer | null>(null);
  const [versionsContainer, setVersionsContainer] = useState<ContentContainer | null>(null);

  /** Push a new history entry with the given hash. */
  const pushHash = useCallback((wsId: string, filePath?: string | null) => {
    const hash = buildHash(wsId, filePath);
    if (window.location.hash !== hash) {
      window.history.pushState(null, '', hash);
    }
  }, []);
  /** Push a history entry for one of the shell's pages. */
  const pushPageHash = useCallback((wsId: string, route: ShellRoute) => {
    const hash = buildShellPageHash(wsId, route);
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
  }, []);

  /** Open a workspace (and optionally a file) from identifiers.
   *  Returns the FileSystemProvider on success, or null on failure. */
  const openFromIds = useCallback(
    async (
      wsId: string,
      filePath: string | null,
      push: boolean,
      view?: EditorView,
      navigationRequestId?: number,
      sharedMode: SharedDocumentMode | null = null,
      folderAccess: FolderAccess = 'prompt',
    ): Promise<FileSystemProvider | null> => {
      const requestId = navigationRequestId ?? ++navigationRequestRef.current;
      if (requestId !== navigationRequestRef.current) return null;
      // Transient (session-only) workspaces -- a loose file or `.dbk` opened
      // from the OS -- carry a pre-built in-memory provider in the registry.
      const transient = getTransientWorkspace(wsId);
      let ws: WorkspaceDescriptor | undefined;
      let fsProvider: FileSystemProvider | null = null;
      if (transient) {
        ws = transient.descriptor;
        fsProvider = transient.provider;
      } else {
        const workspaces = await listWorkspaces();
        ws = workspaces.find((w) => w.id === wsId);
        if (!ws) return null;
        if (ws.type === 'host-native') {
          fsProvider = await createHostProviderFromWorkspace(ws);
          if (!fsProvider) return null;
        } else if (ws.type === 'native') {
          const restored = await (
            await loadNativeFileSystem()
          ).tryRestoreNativeFolder(
            ws.id,
            folderAccess === 'silent' ? { prompt: false, mode: 'readwrite' } : {},
          );
          if (restored.kind !== 'ready') {
            const request: FolderAccessRequest = {
              workspace: ws,
              filePath,
              reason: restored.kind,
              ...(view ? { view } : {}),
            };
            // Startup keeps the first folder it could not open (the last
            // session's); a click replaces it with the one just asked for.
            setFolderAccessRequest((current) =>
              folderAccess === 'silent' ? (current ?? request) : request,
            );
            return null;
          }
          fsProvider = restored.provider;
        } else {
          fsProvider = await createIndexedDbFileSystemProvider(ws.id, ws.name);
        }
      }
      if (!ws || !fsProvider) return null;
      let adopted = false;
      try {
        await touchWorkspace(ws.id);
        if (requestId !== navigationRequestRef.current) return null;

        let openedDocument: EditableShellDocument | null = null;
        const transitioned = await documentSession.transitionWithLoad(async () => {
          if (requestId !== navigationRequestRef.current) return null;
          if (filePath) {
            const document = await loadEditableShellDocument(
              fsProvider,
              filePath,
              outsideInRenderRef.current,
            );
            if (requestId !== navigationRequestRef.current) return null;
            if (document !== null) openedDocument = document;
          }

          return {
            target: openedDocument
              ? createDocumentTarget(
                  fsProvider,
                  ws.id,
                  openedDocument.sourcePath,
                  openedDocument.outsideIn,
                )
              : null,
            content: openedDocument?.content ?? '',
          };
        });
        if (!transitioned) return null;
        const acceptedDocument = openedDocument as EditableShellDocument | null;

        // Once the session has accepted this target, ownership must follow it
        // even if a newer navigation request arrived in the final microtask.
        // The newer request will perform the next serialized transition.
        setProvider(fsProvider);
        adopted = true;
        setActiveWorkspaceId(ws.id);
        if (acceptedDocument) {
          adoptSelectedDocument(acceptedDocument);
          setSelectedFolder(null);
          setFolderEntries([]);
          setShellPage(null);
          const effectiveView = view ?? 'wysiwyg';
          setInitialView(effectiveView);
          setInitialSharedMode(sharedMode);
          // Transient workspaces are session-only; don't persist them as the
          // "last opened" state (the id won't exist after a reload).
          if (!transient) {
            saveLastState({
              workspaceId: wsId,
              filePath: acceptedDocument.displayPath,
              view: effectiveView,
            });
          }
        } else {
          adoptSelectedDocument(null);
          setSelectedFolder(null);
          setFolderEntries([]);
          setShellPage(null);
          setInitialSharedMode(null);
        }

        if (push) {
          pushHash(ws.id, acceptedDocument?.displayPath ?? null);
        }
        return fsProvider;
      } finally {
        if (!transient && !adopted) await getFileSystemProviderV2(fsProvider)?.dispose();
      }
    },
    [adoptSelectedDocument, createDocumentTarget, documentSession, pushHash],
  );

  const adoptTransientWorkspace = useCallback(
    async (options: {
      id: string;
      name: string;
      provider: MemoryFileSystemProvider;
      primaryFile: string;
      origin?: WorkspaceDescriptor['origin'];
      push: boolean;
      navigationRequestId?: number;
      view?: EditorView;
      sharedMode?: SharedDocumentMode | null;
    }): Promise<boolean> => {
      const descriptor: WorkspaceDescriptor = {
        id: options.id,
        name: options.name,
        type: 'transient',
        lastOpened: new Date().toISOString(),
        ...(options.origin ? { origin: options.origin } : {}),
      };
      let opened = false;
      registerTransientWorkspace(descriptor, options.provider);
      try {
        opened =
          (await openFromIds(
            options.id,
            `/${options.primaryFile.replace(/^\/+/, '')}`,
            options.push,
            options.view,
            options.navigationRequestId,
            options.sharedMode ?? null,
          )) !== null;
        // A file the OS launched, or a shared link, can land after first-run
        // startup has already put the welcome screen up. That screen belongs
        // over the welcome document, never over the file the person opened.
        if (opened) closeWelcomeGateway();
        return opened;
      } finally {
        if (!opened && getTransientWorkspace(options.id)?.provider === options.provider) {
          await unregisterTransientWorkspace(options.id);
        }
      }
    },
    [openFromIds, closeWelcomeGateway],
  );

  const openSharedDocument = useCallback(
    async (payload: SharedDocumentPayload, navigationRequestId: number): Promise<boolean> => {
      const id = `transient-shared-${navigationRequestId}`;
      const mem = await createMemoryFileSystemProvider(id, 'Shared document');
      let primaryFile = 'shared.md';
      try {
        const decoded = await decodeDbkWorkspace(payload.archive, {
          targetDocumentPath: primaryFile,
          profile: 'shared-link',
        });
        // Keep the sender's file name, which the link carries, rather than
        // calling every received document "shared". A hand-made link is
        // untrusted, so the name passes through the sender's own sanitizer.
        primaryFile = sharedDocumentFilename(decoded.sourceDocumentPath);
        mem.replaceContents({
          files: decoded.files.map((file) =>
            file.path === decoded.targetDocumentPath ? { ...file, path: primaryFile } : file,
          ),
        });
      } catch (error: unknown) {
        await getFileSystemProviderV2(mem)?.dispose();
        throw error;
      }

      return adoptTransientWorkspace({
        id,
        name: 'Shared document',
        provider: mem,
        primaryFile,
        push: false,
        navigationRequestId,
        view: 'preview',
        sharedMode: payload.mode ?? 'page',
      });
    },
    [adoptTransientWorkspace],
  );

  /**
   * Open the starter document when a workspace has nothing else selected.
   * An existing lone welcome document (under its current or a former name)
   * is selected in any workspace, but the file is only *written* when
   * `seedWhenEmpty` is set — for the app's own default workspace. A folder
   * the user picked is never written to. It opens in Write: the first-run
   * screen covers it until the visitor chooses to read it or start their own.
   */
  const seedWelcomeFile = useCallback(
    async (fs: FileSystemProvider, seedWhenEmpty: boolean, navigationRequestId?: number) => {
      const isCurrent = () =>
        navigationRequestId === undefined || navigationRequestId === navigationRequestRef.current;
      if (!isCurrent()) return;
      const entries = await readProviderDirectory(fs, '/');
      if (!isCurrent()) return;

      // If the only file is the welcome doc, auto-select it. Workspaces seeded
      // before a rename keep their copy under the name it had then.
      const visibleEntries = filterVisibleFileEntries(entries);
      if (
        visibleEntries.length === 1 &&
        visibleEntries[0].kind === 'file' &&
        isWelcomeDocumentPath(visibleEntries[0].path)
      ) {
        const aboutPath = visibleEntries[0].path;
        const content = await readProviderText(fs, aboutPath);
        if (content !== null && isCurrent()) {
          await documentSession.transitionTo(createDocumentTarget(fs, fs.id, aboutPath), content);
          if (!isCurrent()) return;
          adoptRegularDocument(aboutPath);
          setInitialView('wysiwyg');
          setInitialSharedMode(null);
          // No explorer remount: it already lists this file and follows the
          // active path. A remount here closed a workspace dropdown opened
          // while the app was still starting.
          pushHash(fs.id, aboutPath);
          saveLastState({ workspaceId: fs.id, filePath: aboutPath, view: 'wysiwyg' });
          if (!isWelcomeGatewayDismissed()) setShowWelcomeGateway(true);
        }
        return;
      }

      if (!seedWhenEmpty || entries.length > 0) return;

      const welcomePath = WELCOME_DOCUMENT_PATH;
      const welcomeContent = welcomeDocumentContent({
        browserStorage: showBrowserStorageWarning,
        desktopApp,
      });

      let seededContent = welcomeContent;
      try {
        await writeProviderText(fs, welcomePath, welcomeContent, 'create');
      } catch (error: unknown) {
        if (!(error instanceof FsError && error.code === 'already-exists')) throw error;
        const existing = await readProviderText(fs, welcomePath);
        if (existing === null) throw error;
        seededContent = existing;
      }
      if (!isCurrent()) return;
      await documentSession.transitionTo(
        createDocumentTarget(fs, fs.id, welcomePath),
        seededContent,
      );
      if (!isCurrent()) return;
      adoptRegularDocument(welcomePath);
      setInitialView('wysiwyg');
      setInitialSharedMode(null);
      // List the new file in place rather than remounting the explorer, which
      // tore down a workspace dropdown opened while the app was starting. At
      // startup the provider is adopted after this and lists from scratch.
      void explorerRef.current?.refresh();
      pushHash(fs.id, welcomePath);
      saveLastState({ workspaceId: fs.id, filePath: welcomePath, view: 'wysiwyg' });
      if (!isWelcomeGatewayDismissed()) setShowWelcomeGateway(true);
    },
    [
      adoptRegularDocument,
      createDocumentTarget,
      desktopApp,
      documentSession,
      pushHash,
      showBrowserStorageWarning,
    ],
  );

  // Startup is a mount lifecycle, not a reaction to callback identity. Keep
  // the latest implementations available without letting git/provider state
  // changes restart initialization and supersede an OS-open navigation.
  const startupOpenFromIdsRef = useRef(openFromIds);
  startupOpenFromIdsRef.current = openFromIds;

  // The offer is spent once its workspace is open, however that happened.
  useEffect(() => {
    if (folderAccessRequest && folderAccessRequest.workspace.id === activeWorkspaceId) {
      setFolderAccessRequest(null);
    }
  }, [activeWorkspaceId, folderAccessRequest]);

  /** From a click, so the browser may ask; then go where startup meant to. */
  const handleAllowFolderAccess = useCallback(async () => {
    const request = folderAccessRequest;
    if (!request) return;
    let opened: FileSystemProvider | null = null;
    try {
      opened = await openFromIds(request.workspace.id, request.filePath, true, request.view);
    } catch {
      opened = null;
    }
    if (!opened) {
      showToast(
        'error',
        `DocBlocks still can’t open “${request.workspace.name}”. Allow access when the browser asks, or choose the folder again.`,
      );
    }
  }, [folderAccessRequest, openFromIds, showToast]);

  /**
   * Point a folder workspace at a folder the person picks -- it moved, or the
   * browser blocked or lost it -- then open it where they were headed. The
   * workspace keeps its id, so pins and recent documents still lead to it.
   * From a click: the folder picker needs one.
   */
  const chooseFolderAgain = useCallback(
    async (
      workspace: WorkspaceDescriptor,
      filePath: string | null,
      view?: EditorView,
    ): Promise<boolean> => {
      let pickedName: string;
      try {
        pickedName = await (await loadNativeFileSystem()).chooseNativeFolderAgain(workspace.id);
      } catch (error: unknown) {
        if ((error as { readonly name?: unknown } | null)?.name === 'AbortError') return false;
        showToast('error', `DocBlocks couldn’t use that folder. ${describeActionError(error)}`);
        return false;
      }
      let opened: FileSystemProvider | null = null;
      try {
        opened = await openFromIds(workspace.id, filePath, true, view);
      } catch {
        opened = null;
      }
      if (!opened) {
        showToast('error', `DocBlocks couldn’t open “${pickedName}”. Try choosing it again.`);
        return false;
      }
      return true;
    },
    [openFromIds, showToast],
  );

  /**
   * Ways out of a file-tree read problem in a browser folder workspace:
   * access the browser withdrew can be asked for again, and a folder that
   * moved or vanished can be chosen again.
   */
  const fileTreeIssueActions = useCallback(
    (issue: FileTreeReadIssue): readonly FileTreeIssueAction[] => {
      const workspace = activeWorkspaceDescriptor;
      if (!workspace || workspace.id !== activeWorkspaceId || workspace.type !== 'native') {
        return [];
      }
      const chooseAgain: FileTreeIssueAction = {
        label: 'Choose folder…',
        run: async () => {
          await chooseFolderAgain(workspace, null);
          // Opening it again replaced the tree's storage; nothing to retry.
          return false;
        },
      };
      if (issue.code === 'permission-denied') {
        return [
          {
            label: 'Allow access',
            run: async () => {
              const granted = await (await loadNativeFileSystem())
                .requestNativeFolderAccess(workspace.id)
                .catch(() => false);
              if (!granted) {
                showToast(
                  'error',
                  `DocBlocks still can’t open the “${workspace.name}” folder. Allow access when the browser asks, or choose the folder again.`,
                );
              }
              return granted;
            },
          },
          chooseAgain,
        ];
      }
      if (issue.code === 'not-found' && issue.directoryPath === '') return [chooseAgain];
      return [];
    },
    [activeWorkspaceDescriptor, activeWorkspaceId, chooseFolderAgain, showToast],
  );
  const startupOpenSharedDocumentRef = useRef(openSharedDocument);
  startupOpenSharedDocumentRef.current = openSharedDocument;
  const startupSeedWelcomeFileRef = useRef(seedWelcomeFile);
  startupSeedWelcomeFileRef.current = seedWelcomeFile;

  /**
   * First-run "Tour": reveal the welcome document. It is already open in
   * Write under the screen, so this only uncovers it and moves focus into it.
   */
  const [focusAfterWelcome, setFocusAfterWelcome] = useState(false);
  const handleTourWelcome = useCallback(() => {
    closeWelcomeGateway();
    setFocusAfterWelcome(true);
  }, [closeWelcomeGateway]);
  // After the commit that lifts `inert` from the editor (focus cannot enter an
  // inert subtree, and useInert clears it in its own effect, declared earlier).
  useEffect(() => {
    if (!focusAfterWelcome || welcomeScreenShown) return;
    setFocusAfterWelcome(false);
    editorAreaRef.current
      ?.querySelector<HTMLElement>('[contenteditable="true"]')
      ?.focus({ preventScroll: true });
  }, [focusAfterWelcome, welcomeScreenShown]);

  // Workspaces the host deletes along with the app (Android's on-device
  // storage), as it listed them at launch. A host fact, never persisted.
  const [deletedWithAppIds, setDeletedWithAppIds] = useState<ReadonlySet<string>>(() => new Set());

  // Startup reports once per shell, however many times the effect below runs.
  const startupSettledRef = useRef(onStartupSettled);
  startupSettledRef.current = onStartupSettled;
  const startupSettledReported = useRef(false);

  // Initialise workspace on mount -- restore from hash or last-used
  useEffect(() => {
    const requestId = ++navigationRequestRef.current;
    let cancelled = false;
    const isCurrent = () => !cancelled && requestId === navigationRequestRef.current;

    void (async () => {
      const electron = hostSupports('workspaceAuthority');
      let workspaceIdRemap: Readonly<Record<string, string>> = {};
      // Only the app's own default workspace may be seeded with the starter
      // document; hosts mark theirs during reconciliation below.
      const defaultHostWorkspaceIds = new Set<string>();
      const isDefaultWorkspace = (workspaceId: string) =>
        isAppDefaultWorkspace(workspaceId, electron ? defaultHostWorkspaceIds : null);
      // Startup never asks for folder access (see folderAccessRequest). A
      // workspace it could not open is not retried by the fallback below:
      // a folder whose permission check stalls would cost that wait twice.
      const unopenedWorkspaceIds = new Set<string>();
      const openAtStartup = async (
        workspaceId: string,
        filePath: string | null,
        push: boolean,
        view?: EditorView,
      ): Promise<FileSystemProvider | null> => {
        const opened = await startupOpenFromIdsRef.current(
          workspaceId,
          filePath,
          push,
          view,
          requestId,
          null,
          'silent',
        );
        if (!opened) unopenedWorkspaceIds.add(workspaceId);
        return opened;
      };
      if (electron) {
        // Main-process persisted roots are authoritative after an upgrade or
        // collision repair. Reconcile renderer metadata before hash or
        // last-state restoration so an obsolete id cannot reopen a different
        // folder that once shared its legacy id.
        try {
          const localWorkspaces = await listWorkspaces();
          const hostWorkspaces = await getDocBlocksHost().workspaces.list();
          const reconciliation = reconcileElectronWorkspaceDescriptors(
            localWorkspaces,
            hostWorkspaces,
            getDocBlocksHost().env.platform,
            new Date().toISOString(),
          );
          for (const id of reconciliation.removeIds) await removeWorkspace(id);
          for (const workspace of reconciliation.upsert) await saveWorkspace(workspace);
          workspaceIdRemap = reconciliation.idRemap;
          for (const workspace of hostWorkspaces) {
            if (workspace.isDefault === true) defaultHostWorkspaceIds.add(workspace.id);
          }
          if (isCurrent()) {
            setDeletedWithAppIds(
              new Set(
                hostWorkspaces
                  .filter((workspace) => workspace.deletedWithApp === true)
                  .map((workspace) => workspace.id),
              ),
            );
          }
        } catch {
          workspaceAuthorityBarrier.markReady();
          if (isCurrent()) {
            setWorkspaceStartupError(
              'DocBlocks could not verify access to your saved workspaces. Restart the app or open the folder again.',
            );
          }
          return;
        }
      }
      workspaceAuthorityBarrier.markReady();
      if (!isCurrent()) return;

      // Shared links are a distinct, bounded wire format. Never let malformed
      // shared input fall through and become a workspace id.
      const sharedHash = parseSharedDocumentHash(window.location.hash);
      if (sharedHash.kind === 'invalid') {
        setWorkspaceStartupError(sharedHash.message);
        return;
      }
      if (sharedHash.kind === 'valid') {
        try {
          const opened = await startupOpenSharedDocumentRef.current(sharedHash.payload, requestId);
          if (!isCurrent()) return;
          if (!opened) {
            setWorkspaceStartupError('This shared document link could not be opened.');
          }
        } catch (error: unknown) {
          if (isCurrent()) {
            setWorkspaceStartupError(
              error instanceof Error
                ? `This shared document link could not be opened: ${error.message}`
                : 'This shared document link could not be opened.',
            );
          }
        }
        return;
      }

      // A page of the shell's own (Home, Tasks, a folder's page): open its
      // workspace, then show the page once the workspace is in place.
      const pageRoute = parseShellPageHash(window.location.hash);
      if (pageRoute) {
        const restoredWorkspaceId =
          workspaceIdRemap[pageRoute.workspaceId] ?? pageRoute.workspaceId;
        const restoredProvider = await openAtStartup(restoredWorkspaceId, null, false);
        if (!isCurrent()) return;
        if (restoredProvider) {
          setPendingShellRoute({ workspaceId: restoredWorkspaceId, route: pageRoute.route });
          return;
        }
      }

      // Try restoring an ordinary workspace route from the URL hash first.
      const hashState = parseHash();
      if (hashState) {
        const migratedWorkspaceId = workspaceIdRemap[hashState.workspaceId];
        const restoredWorkspaceId = migratedWorkspaceId ?? hashState.workspaceId;
        if (migratedWorkspaceId) {
          window.history.replaceState(null, '', buildHash(restoredWorkspaceId, hashState.filePath));
        }
        const restoredProvider = await openAtStartup(
          restoredWorkspaceId,
          hashState.filePath,
          false,
        );
        if (!isCurrent()) return;
        if (restoredProvider) {
          // If the hash had no file, check whether we should auto-select the welcome doc
          if (!hashState.filePath) {
            await startupSeedWelcomeFileRef.current(
              restoredProvider,
              isDefaultWorkspace(restoredProvider.id),
              requestId,
            );
          }
          return;
        }
      }

      // Asked to open on Home: the last session's workspace, showing Home.
      // A first run has no last session and still sees the welcome screen.
      if (loadLaunchView() === 'home') {
        const last = loadLastState();
        if (last) {
          const homeWorkspaceId = workspaceIdRemap[last.workspaceId] ?? last.workspaceId;
          const opened = await openAtStartup(homeWorkspaceId, null, false);
          if (!isCurrent()) return;
          if (opened) {
            setPendingShellRoute({ workspaceId: homeWorkspaceId, route: { kind: 'home' } });
            return;
          }
        }
      }

      // Try restoring last viewed document from localStorage
      const lastState = loadLastState();
      if (lastState) {
        const restoredWorkspaceId =
          workspaceIdRemap[lastState.workspaceId] ?? lastState.workspaceId;
        if (restoredWorkspaceId !== lastState.workspaceId) {
          saveLastState({ ...lastState, workspaceId: restoredWorkspaceId });
        }
        const restoredProvider = await openAtStartup(
          restoredWorkspaceId,
          lastState.filePath,
          true,
          lastState.view,
        );
        if (!isCurrent()) return;
        if (restoredProvider) return;
      }

      let fsProvider: FileSystemProvider | null = null;
      let createdDefaultWorkspace = false;

      const workspaces = await listWorkspaces();
      if (!isCurrent()) return;
      // On desktop, hide web-only workspaces (indexeddb/native) -- only
      // folder-based workspaces are valid.
      const candidates = electron
        ? workspaces.filter((w) => w.type === 'host-native')
        : workspaces.filter((w) => w.type !== 'host-native');
      // Pick the most recently opened workspace. Reconciliation stamps every
      // newly listed host workspace with the same time, so on a first launch
      // the host's default (e.g. iCloud Drive on iOS) wins the tie.
      const sorted = [...candidates].sort(
        (a, b) =>
          (b.lastOpened ?? '').localeCompare(a.lastOpened ?? '') ||
          Number(defaultHostWorkspaceIds.has(b.id)) - Number(defaultHostWorkspaceIds.has(a.id)),
      );
      for (const ws of sorted) {
        if (ws.type === 'host-native') {
          const p = await createHostProviderFromWorkspace(ws);
          if (!p) continue;
          if (!isCurrent()) {
            await getFileSystemProviderV2(p)?.dispose();
            return;
          }
          await touchWorkspace(ws.id);
          if (!isCurrent()) {
            await getFileSystemProviderV2(p)?.dispose();
            return;
          }
          fsProvider = p;
          break;
        } else if (ws.type === 'native') {
          if (unopenedWorkspaceIds.has(ws.id)) continue;
          const outcome = await (
            await loadNativeFileSystem()
          ).tryRestoreNativeFolder(ws.id, { prompt: false, mode: 'readwrite' });
          if (outcome.kind !== 'ready') {
            if (!isCurrent()) return;
            const request: FolderAccessRequest = {
              workspace: ws,
              filePath: null,
              reason: outcome.kind,
            };
            setFolderAccessRequest((current) => current ?? request);
          } else {
            const restored = outcome.provider;
            if (!isCurrent()) {
              await getFileSystemProviderV2(restored)?.dispose();
              return;
            }
            await touchWorkspace(ws.id);
            if (!isCurrent()) {
              await getFileSystemProviderV2(restored)?.dispose();
              return;
            }
            fsProvider = restored;
            break;
          }
        } else {
          const p = await createIndexedDbFileSystemProvider(ws.id, ws.name);
          if (!isCurrent()) {
            await getFileSystemProviderV2(p)?.dispose();
            return;
          }
          await touchWorkspace(ws.id);
          if (!isCurrent()) {
            await getFileSystemProviderV2(p)?.dispose();
            return;
          }
          fsProvider = p;
          break;
        }
      }

      if (!fsProvider) {
        if (electron) {
          // Desktop: ask the host for the default folder workspace
          // (creates DocBlocks in the OS-resolved Documents folder on first launch).
          const info = await getDocBlocksHost().workspaces.getDefault();
          if (!isCurrent()) return;
          const descriptor: WorkspaceDescriptor = {
            id: info.id,
            name: info.name,
            type: 'host-native',
            rootPath: info.rootPath,
            lastOpened: new Date().toISOString(),
          };
          await saveWorkspace(descriptor);
          if (!isCurrent()) return;
          const p = await createHostFileSystemProvider(info.id, info.name, info.rootPath);
          if (!isCurrent()) {
            await getFileSystemProviderV2(p)?.dispose();
            return;
          }
          fsProvider = p;
        } else {
          // Web: create the IndexedDB default workspace
          const defaultWs = await ensureDefaultWorkspace();
          if (!isCurrent()) return;
          const p = await createIndexedDbFileSystemProvider(defaultWs.id, defaultWs.name);
          if (!isCurrent()) {
            await getFileSystemProviderV2(p)?.dispose();
            return;
          }
          fsProvider = p;
        }
        createdDefaultWorkspace = true;
      }

      let adopted = false;
      try {
        if (!isCurrent()) return;
        // Set the root hash before seeding; seedWelcomeFile replaces it with
        // the welcome path when it opens that document.
        pushHash(fsProvider.id, null);
        await startupSeedWelcomeFileRef.current(
          fsProvider,
          createdDefaultWorkspace || isDefaultWorkspace(fsProvider.id),
          requestId,
        );
        if (!isCurrent()) return;
        setProvider(fsProvider);
        setActiveWorkspaceId(fsProvider.id);
        adopted = true;
      } finally {
        if (!adopted) await getFileSystemProviderV2(fsProvider)?.dispose();
      }
    })()
      .catch(() => {
        if (isCurrent()) {
          setWorkspaceStartupError(
            'DocBlocks could not initialize your workspace. Restart the app or open the folder again.',
          );
        }
      })
      .finally(() => {
        // A run cancelled by unmount (or StrictMode's rehearsal) settles early
        // and proves nothing. One superseded by the user's own navigation does
        // count: the shell is already in their hands.
        if (cancelled || startupSettledReported.current) return;
        startupSettledReported.current = true;
        startupSettledRef.current?.();
      });

    return () => {
      cancelled = true;
      if (navigationRequestRef.current === requestId) navigationRequestRef.current += 1;
    };
  }, [pushHash, workspaceAuthorityBarrier]);

  // Handle browser back/forward
  useEffect(() => {
    const onPopState = () => {
      const requestedHash = window.location.hash;
      const restoreCurrentHash = () => {
        if (!activeWorkspaceId || window.location.hash !== requestedHash) return;
        window.history.replaceState(
          null,
          '',
          shellPage && !selectedFile
            ? buildShellPageHash(activeWorkspaceId, shellPage)
            : buildHash(activeWorkspaceId, selectedFile),
        );
      };
      const sharedHash = parseSharedDocumentHash(requestedHash);
      if (sharedHash.kind === 'invalid') {
        restoreCurrentHash();
        showToast('error', sharedHash.message);
        return;
      }
      if (sharedHash.kind === 'valid') {
        const requestId = ++navigationRequestRef.current;
        void openSharedDocument(sharedHash.payload, requestId)
          .then((opened) => {
            if (!opened) restoreCurrentHash();
          })
          .catch((error: unknown) => {
            restoreCurrentHash();
            showToast(
              'error',
              error instanceof Error
                ? 'DocBlocks could not open the shared document: ' + error.message
                : 'DocBlocks could not open the shared document.',
            );
          });
        return;
      }

      const pageRoute = parseShellPageHash(requestedHash);
      if (pageRoute) {
        if (pageRoute.workspaceId === activeWorkspaceId) {
          setPendingShellRoute(pageRoute);
          return;
        }
        void openFromIds(pageRoute.workspaceId, null, false)
          .then((opened) => {
            if (opened) setPendingShellRoute(pageRoute);
            else restoreCurrentHash();
          })
          .catch(() => restoreCurrentHash());
        return;
      }

      const hashState = parseHash();
      if (hashState) {
        void openFromIds(hashState.workspaceId, hashState.filePath, false)
          .then((opened) => {
            if (!opened) restoreCurrentHash();
          })
          .catch((error: unknown) => {
            restoreCurrentHash();
            showToast(
              'error',
              error instanceof Error
                ? 'DocBlocks could not switch documents: ' + error.message
                : 'DocBlocks could not switch documents.',
            );
          });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [activeWorkspaceId, openFromIds, openSharedDocument, selectedFile, shellPage, showToast]);

  useEffect(() => {
    if (!showBrowserStorageWarning || typeof navigator === 'undefined') return;
    const storage = navigator.storage;
    if (!storage || typeof storage.persisted !== 'function') return;

    let cancelled = false;
    void storage
      .persisted()
      .then((persistent) => {
        if (!cancelled) setBrowserStoragePersistent(persistent);
      })
      .catch(() => {
        // Ignore unsupported/denied checks; the menu action can still try persist().
      });

    return () => {
      cancelled = true;
    };
  }, [showBrowserStorageWarning]);

  // Browser PWA install plumbing. Chromium fires `beforeinstallprompt` when
  // the app is installable; stashing it (after preventDefault) lets the app
  // menu offer "Install DocBlocks…" on our terms. `appinstalled` fires for
  // any install path (menu item or the browser's own omnibox affordance).
  useEffect(() => {
    if (hasDocBlocksHost() || typeof window === 'undefined') return;
    const onBeforeInstallPrompt = (e: BeforeInstallPromptEvent) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };
    const onAppInstalled = () => {
      setInstallPromptEvent(null);
      // Chromium auto-grants persistent storage to installed apps -- re-probe
      // so the "Keep data in browser for longer" nag retires itself.
      const storage = navigator.storage;
      if (storage && typeof storage.persisted === 'function') {
        storage
          .persisted()
          .then((persistent) => {
            if (persistent) setBrowserStoragePersistent(true);
          })
          .catch(() => {
            // Probe is best-effort; the manual menu action still works.
          });
      }
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const handleInstallApp = useCallback(async () => {
    const promptEvent = installPromptEvent;
    // prompt() is single-use: clear the stash up front and rely on the
    // browser re-firing beforeinstallprompt if the user dismisses.
    setInstallPromptEvent(null);
    if (!promptEvent) return;
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } catch {
      // The prompt was already consumed or is not allowed right now.
    }
  }, [installPromptEvent]);

  // Track view mode changes (Editor/Raw/Play tabs) and persist to localStorage
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest?.('[data-view]');
      if (target) {
        const view = target.getAttribute('data-view') as EditorView;
        if (view) {
          // The user found the view tabs on their own -- the gateway's job is done.
          closeWelcomeGateway();
        }
        if (view && activeWorkspaceId && selectedFile) {
          saveLastState({ workspaceId: activeWorkspaceId, filePath: selectedFile, view });
        }
      }
    };
    window.addEventListener('click', handler, true);
    return () => window.removeEventListener('click', handler, true);
  }, [activeWorkspaceId, selectedFile, closeWelcomeGateway]);

  // The comparison opens when the user asks (the conflict notice's Resolve)
  // or tries to do something the conflict blocks: saving, or leaving the
  // document. It never opens by itself, since a conflict can arrive mid-sentence.
  const [showConflictComparison, setShowConflictComparison] = useState(false);
  const conflictTargetKey = documentSnapshot.conflict?.targetKey ?? null;
  useEffect(() => {
    // A conflict that settled by itself takes its comparison with it, so the
    // next one does not open on its own.
    if (conflictTargetKey === null) setShowConflictComparison(false);
  }, [conflictTargetKey]);

  const saveActiveDocument = useCallback(() => {
    void (async () => {
      try {
        await documentSession.flush('manual');
        showToast('success', 'Saved. You’re all set.');
      } catch (error: unknown) {
        if (error instanceof DocumentSessionConflictError) setShowConflictComparison(true);
        showToast(
          'error',
          isQuotaExceededError(error)
            ? 'Could not save -- browser storage is full. Free up space or back up your work.'
            : error instanceof Error
              ? error.message
              : 'Could not save this document.',
        );
      }
    })();
  }, [documentSession, showToast]);
  useEffect(() => {
    return () => {
      if (saveToastTimerRef.current) clearTimeout(saveToastTimerRef.current);
    };
  }, []);

  // One-time passive notice when the host reports the app is fully cached
  // for offline use. Mirrors the save toast's look and self-dismissal.
  const [offlineReadyToast, setOfflineReadyToast] = useState(false);
  const offlineReadyAnnouncedRef = useRef(false);
  useEffect(() => {
    if (!offlineReady || offlineReadyAnnouncedRef.current) return;
    offlineReadyAnnouncedRef.current = true;
    setOfflineReadyToast(true);
    const timer = setTimeout(() => setOfflineReadyToast(false), 3000);
    return () => clearTimeout(timer);
  }, [offlineReady]);

  // Quota-exhaustion banner. The session clears `error` on every keystroke
  // and at each retry, so the raw snapshot flickers during a failing
  // type/retry loop -- latch it, and release only when a commit succeeds.
  // Known gap: version-snapshot writes (squisq's DocumentVersionManager)
  // swallow their own failures upstream (`SaveVersionResult` has no error
  // variant), but they hit the same provider, so the primary autosave
  // latches this banner within one edit cycle anyway.
  const [storageFull, setStorageFull] = useState(false);
  useEffect(() => {
    if (documentSnapshot.error && isQuotaExceededError(documentSnapshot.error)) {
      setStorageFull(true);
    } else if (documentSnapshot.status === 'saved') {
      setStorageFull(false);
    }
  }, [documentSnapshot.error, documentSnapshot.status]);

  // Any other save failure. Without this nothing on screen says the document
  // stopped saving -- most often a browser folder whose access Chrome
  // withdrew while the tab sat in the background.
  const [saveFailure, setSaveFailure] = useState<SaveFailure | null>(null);
  const saveAccessCheckRef = useRef<string | null>(null);
  useEffect(() => {
    const error = documentSnapshot.error;
    const status = documentSnapshot.status;
    const targetKey = documentSnapshot.targetKey;
    if (!targetKey || status === 'saved' || status === 'idle' || status === 'closed') {
      saveAccessCheckRef.current = null;
      setSaveFailure(null);
      return;
    }
    setSaveFailure((current) => (current && current.targetKey !== targetKey ? null : current));
    // Quota and conflicts have notices of their own.
    if (!error || isQuotaExceededError(error) || documentSnapshot.conflict) return;
    setSaveFailure(
      (current) =>
        current ?? { targetKey, since: Date.now(), access: null, overdue: false, dismissed: false },
    );
    if (!isPermissionDeniedError(error) || saveAccessCheckRef.current === targetKey) return;
    // Refused: find out, without asking, whether browser access lapsed.
    saveAccessCheckRef.current = targetKey;
    const workspaceId = activeWorkspaceId;
    const descriptor = activeWorkspaceDescriptor;
    void (async (): Promise<LapsedSaveAccess | null> => {
      if (!workspaceId) return null;
      const origin = getTransientWorkspace(workspaceId)?.descriptor.origin;
      if (origin && (origin.kind === 'web-file' || origin.kind === 'web-dbk')) {
        const state = await queryHandlePermission(origin.handle, 'readwrite');
        return state === 'granted' || state === 'unsupported'
          ? null
          : { kind: 'file', handle: origin.handle, name: origin.name };
      }
      if (descriptor?.id !== workspaceId || descriptor.type !== 'native') return null;
      const lapsed = await (await loadNativeFileSystem()).nativeFolderAccessLapsed(workspaceId);
      return lapsed ? { kind: 'folder', workspaceId, name: descriptor.name } : null;
    })()
      .catch(() => null)
      .then((access) => {
        if (!access) return;
        setSaveFailure((current) =>
          current && current.targetKey === targetKey ? { ...current, access } : current,
        );
      });
  }, [
    activeWorkspaceDescriptor,
    activeWorkspaceId,
    documentSnapshot.conflict,
    documentSnapshot.error,
    documentSnapshot.status,
    documentSnapshot.targetKey,
  ]);
  useEffect(() => {
    if (!saveFailure || saveFailure.overdue) return;
    const { targetKey, since } = saveFailure;
    const timer = setTimeout(
      () =>
        setSaveFailure((current) =>
          current && current.targetKey === targetKey && current.since === since
            ? { ...current, overdue: true }
            : current,
        ),
      Math.max(0, since + SAVE_FAILURE_NOTICE_DELAY_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [saveFailure]);
  const saveFailureNotice =
    saveFailure &&
    saveFailure.targetKey === documentSnapshot.targetKey &&
    !saveFailure.dismissed &&
    (saveFailure.access !== null || saveFailure.overdue) &&
    !storageFull &&
    !documentSnapshot.conflict
      ? saveFailure
      : null;

  /** From the notice's button: ask again for lapsed access, then save. */
  const handleRetrySave = useCallback(async () => {
    const access = saveFailure?.access ?? null;
    if (access) {
      let granted = false;
      try {
        granted =
          access.kind === 'folder'
            ? await (await loadNativeFileSystem()).requestNativeFolderAccess(access.workspaceId)
            : await requestHandlePermission(access.handle, 'readwrite');
      } catch {
        granted = false;
      }
      if (!granted) {
        showToast(
          'error',
          access.kind === 'folder'
            ? `DocBlocks still can’t save in the “${access.name}” folder. Allow access when the browser asks.`
            : `DocBlocks still can’t save “${access.name}”. Allow access when the browser asks.`,
        );
        return;
      }
    }
    try {
      await documentSession.flush('manual');
    } catch {
      showToast('error', 'DocBlocks still couldn’t save this document. Your edits are still here.');
    }
  }, [documentSession, saveFailure, showToast]);

  // Ask the browser to make origin storage durable the first time real work
  // is saved (browser surface only, once per session). Chromium decides
  // silently -- installed apps are auto-granted; Firefox may show one prompt
  // at this meaningful moment rather than at page load.
  const autoPersistRequestedRef = useRef(false);
  useEffect(() => {
    if (!showBrowserStorageWarning || browserStoragePersistent) return;
    if (autoPersistRequestedRef.current) return;
    if (documentSnapshot.status !== 'saved') return;
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage || typeof storage.persist !== 'function') return;
    autoPersistRequestedRef.current = true;
    storage
      .persist()
      .then((granted) => {
        if (granted) setBrowserStoragePersistent(true);
      })
      .catch(() => {
        // Best-effort; the manual menu action remains available.
      });
  }, [showBrowserStorageWarning, browserStoragePersistent, documentSnapshot.status]);

  // Per-file media: for `notes.md` images live in `notes_files/` beside it.
  // Rebuilds whenever the provider or selected file changes. A layout effect:
  // the editor waits for a media provider built for the current file (see
  // `mediaProviderCurrent`), and this lets it mount before paint instead of a
  // frame later.
  useLayoutEffect(() => {
    if (!provider || !selectedFile) {
      mediaContainerRef.current = null;
      versionsContainerRef.current = null;
      setMediaProvider(null);
      setMediaProviderScope(null);
      setVersionsContainer(null);
      return;
    }
    setMediaProviderScope({ provider, file: selectedFile, outsideIn: selectedOutsideIn });
    if (selectedOutsideIn) {
      const container = createOutsideInContentContainer(provider, selectedOutsideIn);
      const mp = createMediaProviderFromContainer(container);
      mediaContainerRef.current = container;
      versionsContainerRef.current = container;
      setMediaProvider(mp);
      setVersionsContainer(container);
      return () => mp.dispose();
    }
    const parentDir = dirnameOf(selectedFile);
    const base = basenameOf(selectedFile);
    const baseNoExt = base.replace(/\.[^.]+$/, '');
    // A loose OS-opened file reads the media its session copy lacks from disk.
    const readBeside = looseFileMediaReader(provider.id);
    const container = createMediaContainer(provider, parentDir, readBeside);
    const vPrefix = parentDir ? `${parentDir}/${baseNoExt}_files` : `${baseNoExt}_files`;
    // Narration timings and audio mapping are read through this container, so
    // a loose file reads them from beside it too (writes stay in the session).
    const vContainer = createMediaContainer(provider, vPrefix, readBeside, {
      documentMediaPrefix: `${baseNoExt}_files`,
    });
    const mp = createFileMediaProvider(container, base, {
      readDocumentRelative: createDocumentRelativeMediaReader(
        createMediaContainer(provider, '', readBeside),
        parentDir,
      ),
    });
    mediaContainerRef.current = container;
    versionsContainerRef.current = vContainer;
    setMediaProvider(mp);
    setVersionsContainer(vContainer);
    return () => {
      mp.dispose();
    };
  }, [provider, selectedFile, selectedOutsideIn, mediaEpoch]);

  // Processed-audio renders for media-edit recipes (denoise, de-breath,
  // loudness), one manager per document media scope. Shared by the editor and
  // the video export so both see the same renders. Loaded on demand so the
  // shell bundle never carries the render engine.
  const [mediaEditRenders, setMediaEditRenders] = useState<MediaEditRenderManager | null>(null);
  // Auto-create presentation video narrates with the host's voices, renders
  // as Export video does, and saves through the same destination flow.
  const autoVideoHost = useMemo<AiAutoVideoHost | undefined>(
    () =>
      speech && hostSupports('speechOutput')
        ? {
            speech,
            ...(saveRenderedImageOutput ? { saveVideo: saveRenderedImageOutput } : {}),
            mediaEditRenders,
            ...(ffmpegWasm ? { ffmpegWasm } : {}),
          }
        : undefined,
    [speech, saveRenderedImageOutput, mediaEditRenders, ffmpegWasm],
  );
  useEffect(() => {
    setMediaEditRenders(null);
    if (!mediaProvider) return;
    let manager: MediaEditRenderManager | null = null;
    let cancelled = false;
    void import('@bendyline/squisq-video-react/media-edit').then(
      ({ createMediaEditRenderManager }) => {
        if (cancelled) return;
        manager = createMediaEditRenderManager({ mediaProvider });
        setMediaEditRenders(manager);
      },
      () => {
        // Media edits are optional: without the engine the editor simply
        // offers no audio cleanup.
      },
    );
    return () => {
      cancelled = true;
      manager?.dispose();
    };
  }, [mediaProvider]);

  const documentLinkProvider = useDocumentLinkProvider(
    workspaceIndex.index,
    selectedSourceFile ?? selectedFile,
    workspaceIndex.ensure,
  );

  // Expose a DocumentVersionManager via versioningRef when requested.
  useEffect(() => {
    const ref = versioningRef;
    if (!ref) return;
    const assign = (mgr: DocumentVersionManager | null) => {
      if (typeof ref === 'function') ref(mgr);
      else (ref as React.MutableRefObject<DocumentVersionManager | null>).current = mgr;
    };
    if (!effectiveVersioning || !versionsContainer || !selectedFile) {
      assign(null);
      return;
    }
    const base = stripExtension(basenameOf(selectedFile));
    const mgr = new DocumentVersionManager(versionsContainer, {
      basename: versionBasename ?? base,
    });
    assign(mgr);
    return () => assign(null);
  }, [versioningRef, effectiveVersioning, versionBasename, selectedFile, versionsContainer]);

  // An open generated catalog file is rewritten by the catalog scheduler,
  // which providers without a watcher (IndexedDB, File System Access) never
  // report. Re-read it once after each run that rewrote it.
  const managedOutputRefreshToken = useMemo(() => {
    if (!selectedManagedOutput || !selectedFile || !workspaceOutputsResult) return null;
    return workspaceOutputsResult.outputs.some(
      (output) => output.status === 'written' && sameProviderPath(output.path, selectedFile),
    )
      ? workspaceOutputsResult
      : null;
  }, [selectedFile, selectedManagedOutput, workspaceOutputsResult]);

  // Keep the open document in step with the file underneath it: watch events
  // where the provider has them, and a re-check whenever the app comes back.
  // The applied result needs no handling here: observeExternal increments the
  // session generation, and the editor remount key and content derive from it.
  const reportDocumentCheckFailed = useCallback(() => {
    showToast('error', 'Could not check this document for changes made elsewhere.');
  }, [showToast]);
  const checkOpenDocument = useExternalDocumentObserver({
    provider,
    path: selectedImage ? null : (selectedSourceFile ?? selectedFile),
    targetKey: documentSnapshot.targetKey,
    session: documentSession,
    refreshToken: managedOutputRefreshToken,
    // Storage on a phone or tablet reports no changes by itself, and a synced
    // folder can change while the app stays open.
    heartbeatMs: hostSupports('nativeWorkspaces') ? UNWATCHED_DOCUMENT_HEARTBEAT_MS : null,
    onCheckFailed: reportDocumentCheckFailed,
  });

  const transitionAwayFromDocument = useCallback(
    async (requestId: number): Promise<boolean> => {
      if (requestId !== navigationRequestRef.current) return false;
      try {
        const transitioned = await documentSession.transitionWithLoad(async () =>
          requestId === navigationRequestRef.current ? { target: null, content: '' } : null,
        );
        if (!transitioned || requestId !== navigationRequestRef.current) return false;
        return true;
      } catch (error: unknown) {
        if (error instanceof DocumentSessionConflictError) setShowConflictComparison(true);
        showToast(
          'error',
          error instanceof Error
            ? 'DocBlocks could not save this document: ' + error.message
            : 'DocBlocks could not save this document.',
        );
        return false;
      }
    },
    [documentSession, showToast],
  );

  const readConflictFile = useCallback(async () => {
    const path = selectedSourceFile ?? selectedFile;
    // Transient providers describe an in-memory copy, not the origin file's
    // save time. Do not present its timestamp as the durable file's metadata.
    if (!provider || !path || (activeWorkspaceId && getTransientWorkspace(activeWorkspaceId))) {
      return null;
    }
    return readStableFileSnapshot(provider, path);
  }, [provider, selectedSourceFile, selectedFile, activeWorkspaceId]);

  const handleUseExternalDocument = useCallback(async () => {
    const conflictKey = documentSession.getSnapshot().conflict?.targetKey;
    const pendingDbk = conflictKey ? pendingDbkConflictsRef.current.get(conflictKey) : undefined;
    try {
      if (pendingDbk) {
        pendingDbk.provider.replaceContents(pendingDbk.snapshot);
        pendingDbkConflictsRef.current.delete(conflictKey!);
        setMediaEpoch((epoch) => epoch + 1);
        setExplorerKey((key) => key + 1);
      }
      const snapshot = await documentSession.resolveConflict('use-external');
      if (!snapshot.targetKey) {
        adoptSelectedDocument(null);
        if (activeWorkspaceId) pushHash(activeWorkspaceId, null);
      }
      return true;
    } catch (error: unknown) {
      setSaveToast({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not reload the external document.',
      });
      return false;
    }
  }, [activeWorkspaceId, adoptSelectedDocument, documentSession, pushHash]);

  const handleKeepLocalDocument = useCallback(async () => {
    const conflictKey = documentSession.getSnapshot().conflict?.targetKey;
    try {
      await documentSession.resolveConflict('use-local');
      if (conflictKey) pendingDbkConflictsRef.current.delete(conflictKey);
      setSaveToast({ kind: 'success', message: 'Your version was saved.' });
      return true;
    } catch (error: unknown) {
      setSaveToast({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not save your version.',
      });
      return false;
    }
  }, [documentSession]);

  const handleUseMergedDocument = useCallback(
    async (content: string) => {
      const conflictKey = documentSession.getSnapshot().conflict?.targetKey;
      try {
        await documentSession.resolveConflict('use-merged', { content });
        if (conflictKey) pendingDbkConflictsRef.current.delete(conflictKey);
        setSaveToast({ kind: 'success', message: 'Your combined version was saved.' });
        return true;
      } catch {
        setSaveToast({ kind: 'error', message: 'Could not save your combined version.' });
        return false;
      }
    },
    [documentSession],
  );

  // A version of the open document was kept as its own document beside it.
  const handleVersionDocumentCreated = useCallback(
    (path: string) => {
      if (activeWorkspaceId) afterWorkspaceCommit(activeWorkspaceId, path);
      setExplorerKey((key) => key + 1);
    },
    [activeWorkspaceId, afterWorkspaceCommit],
  );
  const reportVersionsError = useCallback(
    (message: string) => showToast('error', message),
    [showToast],
  );
  // Other versions of the open document waiting for review, for its explorer row.
  const [openDocumentVersionCount, setOpenDocumentVersionCount] = useState(0);

  // Save less eagerly where a sync service keeps and uploads every version.
  const workspaceLocation =
    activeWorkspaceDescriptor?.id === activeWorkspaceId
      ? (activeWorkspaceDescriptor?.rootPath ?? null)
      : null;
  const mobileHost = hostEnvironment?.surface === 'capacitor';
  useEffect(() => {
    documentSession.setAutoSavePacing(
      autoSavePacingFor({ location: workspaceLocation, mobile: mobileHost }),
    );
  }, [documentSession, mobileHost, workspaceLocation]);

  useEffect(() => {
    const needsWarning = ['dirty', 'saving', 'error', 'conflict'].includes(documentSnapshot.status);
    if (!documentSnapshot.targetKey) return;
    const flushBestEffort = () => {
      void documentSession.flush('close').catch(() => {
        // A browser cannot await asynchronous storage during teardown. The
        // beforeunload warning remains active when persistence is unresolved.
      });
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flushBestEffort();
      if (!needsWarning) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const onPageHide = () => flushBestEffort();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushBestEffort();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [documentSession, documentSnapshot.status, documentSnapshot.targetKey]);

  // Electron can defer window destruction and await this acknowledgement.
  // Browser unload remains best-effort, which is why continuous autosave is
  // still the primary durability mechanism.
  useEffect(() => {
    const lifecycle = maybeGetDocBlocksHost()?.lifecycle;
    if (!hostSupports('guardedClose') || !lifecycle) return;
    const stopPrepare = lifecycle.onPrepareClose(async (request) => {
      preparedCloseRequestRef.current = request.requestId;
      try {
        return await prepareHostLifecycle(documentSession, request);
      } catch (error: unknown) {
        preparedCloseRequestRef.current = null;
        return {
          status: 'blocked' as const,
          code:
            error instanceof DocumentSessionConflictError
              ? ('external-conflict' as const)
              : ('save-failed' as const),
          message: error instanceof Error ? error.message : 'Could not save the document.',
        };
      }
    });
    const stopCancel = lifecycle.onCancelClose?.((requestId) => {
      if (preparedCloseRequestRef.current !== requestId) return;
      preparedCloseRequestRef.current = null;
      documentSession.cancelClose();
    });
    return () => {
      stopPrepare();
      stopCancel?.();
    };
  }, [documentSession]);

  /**
   * Switch to a workspace. Resolves whether it opened. It does not mark the
   * workspace as recently used: callers do that once it has opened (the
   * picker does it itself), so a folder that failed to open does not become
   * the one startup tries first next time.
   */
  const handleWorkspaceSelect = useCallback(
    async (ws: WorkspaceDescriptor): Promise<boolean> => {
      const requestId = ++navigationRequestRef.current;
      let nextProvider: FileSystemProvider | null = null;
      const transient = getTransientWorkspace(ws.id);
      if (transient) {
        nextProvider = transient.provider;
      } else if (ws.type === 'host-native') {
        nextProvider = await createHostProviderFromWorkspace(ws);
        if (!nextProvider) return false;
      } else if (ws.type === 'native') {
        const restored = await (await loadNativeFileSystem()).tryRestoreNativeFolder(ws.id);
        if (restored.kind !== 'ready') {
          // The current workspace stays open; say why this one did not, with
          // the way back in (ask again, or choose the folder again).
          if (requestId === navigationRequestRef.current) {
            setFolderAccessRequest({ workspace: ws, filePath: null, reason: restored.kind });
          }
          return false;
        }
        nextProvider = restored.provider;
      } else {
        nextProvider = await createIndexedDbFileSystemProvider(ws.id, ws.name);
      }
      if (requestId !== navigationRequestRef.current) return false;
      if (!(await transitionAwayFromDocument(requestId))) return false;
      setProvider(nextProvider);
      setActiveWorkspaceId(ws.id);
      adoptSelectedDocument(null);
      setSelectedFolder(null);
      setFolderEntries([]);
      pushHash(ws.id, null);
      return true;
    },
    [adoptSelectedDocument, pushHash, transitionAwayFromDocument],
  );

  const unpinDocument = useCallback((document: Pick<PinnedDocument, 'workspaceId' | 'path'>) => {
    const key = pinnedDocumentKey(document);
    setPinnedDocuments((current) => removePinnedDocument(current, document));
    setPinnedDocumentAvailability((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }, []);

  const confirmMissingPinnedDocument = useCallback(
    async (document: PinnedDocument) => {
      setPinnedAvailability(document, 'missing');
      const shouldUnpin = await confirmAction({
        title: 'File not found',
        message: missingPinnedDocumentMessage(document),
        confirmLabel: 'OK',
        cancelLabel: 'Cancel',
      });
      if (shouldUnpin) unpinDocument(document);
    },
    [confirmAction, setPinnedAvailability, unpinDocument],
  );

  const handleTogglePin = useCallback(
    (path: string) => {
      if (!activeWorkspaceId || !provider) return;
      const canonicalPath = parseWorkspacePath(path);
      if (!canonicalPath) return;
      const document: PinnedDocument = {
        workspaceId: activeWorkspaceId,
        workspaceName: activeWorkspaceDescriptor?.name ?? provider.label,
        path: canonicalPath,
      };
      const alreadyPinned = pinnedDocuments.some(
        (candidate) => pinnedDocumentKey(candidate) === pinnedDocumentKey(document),
      );
      setPinnedDocuments((current) => togglePinnedDocument(current, document));
      if (alreadyPinned) {
        setPinnedDocumentAvailability((current) => {
          const key = pinnedDocumentKey(document);
          if (!current.has(key)) return current;
          const next = new Map(current);
          next.delete(key);
          return next;
        });
      } else {
        setPinnedAvailability(document, 'available');
      }
    },
    [
      activeWorkspaceDescriptor?.name,
      activeWorkspaceId,
      pinnedDocuments,
      provider,
      setPinnedAvailability,
    ],
  );

  const activeWorkspacePinnedPaths = useMemo(
    () =>
      pinnedDocuments
        .filter((document) => document.workspaceId === activeWorkspaceId)
        .map((document) => document.path),
    [activeWorkspaceId, pinnedDocuments],
  );

  const handlePinnedDocumentSelect = useCallback(
    async (document: PinnedDocumentListItem) => {
      const requestId = ++navigationRequestRef.current;
      const workspace = await getWorkspace(document.workspaceId);
      if (requestId !== navigationRequestRef.current) return;
      if (!workspace) {
        await confirmMissingPinnedDocument(document);
        return;
      }

      let nextProvider: FileSystemProvider | null =
        activeWorkspaceId === workspace.id ? provider : null;
      let ownsNextProvider = false;
      let adoptedNextProvider = nextProvider !== null;
      try {
        if (!nextProvider) {
          const transient = getTransientWorkspace(workspace.id);
          if (transient) {
            nextProvider = transient.provider;
          } else if (workspace.type === 'host-native') {
            nextProvider = hostSupports('nativeWorkspaces')
              ? await createHostProviderFromWorkspace(workspace)
              : null;
            ownsNextProvider = nextProvider !== null;
          } else if (workspace.type === 'native') {
            const restored = await (
              await loadNativeFileSystem()
            ).tryRestoreNativeFolder(workspace.id);
            if (restored.kind === 'ready') {
              nextProvider = restored.provider;
              ownsNextProvider = true;
            } else if (requestId === navigationRequestRef.current) {
              // The banner's way back in opens the pinned document after.
              setPinnedAvailability(document, 'unknown');
              setFolderAccessRequest({
                workspace,
                filePath: `/${document.path.replace(/^\/+/, '')}`,
                reason: restored.kind,
              });
              return;
            }
          } else {
            nextProvider = await createIndexedDbFileSystemProvider(workspace.id, workspace.name);
            ownsNextProvider = true;
          }
        }
        if (requestId !== navigationRequestRef.current) return;
        if (!nextProvider) {
          setPinnedAvailability(document, 'unknown');
          showToast(
            'error',
            `DocBlocks could not open “${workspace.name}”. Open that workspace and grant access, then try again.`,
          );
          return;
        }
        const openedProvider = nextProvider;

        let exists: boolean;
        try {
          exists = await providerEntryExists(openedProvider, document.path);
        } catch (error: unknown) {
          setPinnedAvailability(document, 'unknown');
          showToast(
            'error',
            error instanceof Error ? error.message : 'Could not check the pinned document.',
          );
          return;
        }
        if (requestId !== navigationRequestRef.current) return;
        if (!exists) {
          await confirmMissingPinnedDocument(document);
          return;
        }

        let disappearedDuringRead = false;
        let openedDocument: EditableShellDocument | null = null;
        const transitioned = await documentSession.transitionWithLoad(async () => {
          if (requestId !== navigationRequestRef.current) return null;
          openedDocument = await loadEditableShellDocument(
            openedProvider,
            document.path,
            outsideInRenderRef.current,
          );
          if (openedDocument === null) {
            disappearedDuringRead = true;
            return null;
          }
          if (requestId !== navigationRequestRef.current) return null;
          return {
            target: createDocumentTarget(
              openedProvider,
              workspace.id,
              openedDocument.sourcePath,
              openedDocument.outsideIn,
            ),
            content: openedDocument.content,
          };
        });
        if (!transitioned) {
          if (disappearedDuringRead) await confirmMissingPinnedDocument(document);
          return;
        }
        if (requestId !== navigationRequestRef.current) return;

        adoptedNextProvider = true;
        setProvider(openedProvider);
        setActiveWorkspaceId(workspace.id);
        setActiveWorkspaceDescriptor(workspace);
        if (!openedDocument) return;
        adoptSelectedDocument(openedDocument);
        setSelectedFolder(null);
        setFolderEntries([]);
        setInitialView('wysiwyg');
        setInitialSharedMode(null);
        setExplorerKey((key) => key + 1);
        setPinnedAvailability(document, 'available');
        closeWelcomeGateway();
        pushHash(workspace.id, document.path);
        saveLastState({ workspaceId: workspace.id, filePath: document.path, view: 'wysiwyg' });
        if (singlePane) setMobileShowEditor(true);
        void touchWorkspace(workspace.id).catch(() => undefined);
      } catch (error: unknown) {
        showToast(
          'error',
          error instanceof Error ? error.message : 'Could not open the pinned document.',
        );
      } finally {
        if (nextProvider && ownsNextProvider && !adoptedNextProvider) {
          try {
            await getFileSystemProviderV2(nextProvider)?.dispose();
          } catch {
            // Preserve the navigation result; disposal is best-effort here.
          }
        }
      }
    },
    [
      activeWorkspaceId,
      adoptSelectedDocument,
      closeWelcomeGateway,
      confirmMissingPinnedDocument,
      createDocumentTarget,
      documentSession,
      singlePane,
      provider,
      pushHash,
      setPinnedAvailability,
      showToast,
    ],
  );

  const handleMoveTransientWorkspace = useCallback(
    async (destinationWorkspaceId: string) => {
      if (!activeWorkspaceId || !provider || !selectedFile) {
        throw new Error('Select the temporary document before copying it.');
      }
      const transient = getTransientWorkspace(activeWorkspaceId);
      if (!transient || transient.provider !== provider) {
        throw new Error('This workspace is no longer temporary.');
      }
      const destination = transientMoveDestinations.find(
        (workspace) => workspace.id === destinationWorkspaceId,
      );
      if (!destination) {
        throw new Error('That destination workspace is no longer available.');
      }

      const requestId = ++navigationRequestRef.current;
      let destinationProvider: FileSystemProvider | null = null;
      let adoptedDestination = false;
      const sourceTargetKey = documentSnapshot.targetKey;

      try {
        if (destination.type === 'host-native') {
          destinationProvider = await createHostProviderFromWorkspace(destination);
        } else if (destination.type === 'native') {
          destinationProvider = await (
            await loadNativeFileSystem()
          ).restoreNativeFolder(destination.id);
        } else {
          destinationProvider = await createIndexedDbFileSystemProvider(
            destination.id,
            destination.name,
          );
        }
        if (!destinationProvider) {
          throw new Error(
            `DocBlocks could not open “${destination.name}”. Open that workspace and grant access, then try again.`,
          );
        }
        const openedDestination = destinationProvider;

        const moved = await documentSession.transitionWithLoad(async () => {
          if (requestId !== navigationRequestRef.current) return null;
          const content = await readProviderText(provider, selectedFile);
          if (content === null) {
            throw new Error('The temporary document is no longer available.');
          }
          // A loose OS-opened file's session reads its pictures and clips from
          // beside the original on disk; bring them in so the copy carries them.
          const readBeside = looseFileMediaReader(activeWorkspaceId);
          if (readBeside) {
            await addLooseFileMediaToSession(provider, selectedFile, content, readBeside);
          }
          await copyTransientWorkspaceContents(provider, openedDestination);
          return {
            target: createDocumentTarget(openedDestination, destination.id, selectedFile),
            content,
          };
        });
        if (!moved) {
          throw new Error('The copy was interrupted by another navigation request.');
        }

        adoptedDestination = true;
        setProvider(openedDestination);
        setActiveWorkspaceId(destination.id);
        setActiveWorkspaceDescriptor(destination);
        adoptRegularDocument(selectedFile);
        setPinnedDocuments((current) =>
          movePinnedDocumentsToWorkspace(current, activeWorkspaceId, {
            workspaceId: destination.id,
            workspaceName: destination.name,
          }),
        );
        setSelectedFolder(null);
        setFolderEntries([]);
        setInitialView('wysiwyg');
        setInitialSharedMode(null);
        setExplorerKey((key) => key + 1);
        closeWelcomeGateway();
        pushHash(destination.id, selectedFile);
        saveLastState({
          workspaceId: destination.id,
          filePath: selectedFile,
          view: 'wysiwyg',
        });
        if (singlePane) setMobileShowEditor(true);
        void touchWorkspace(destination.id).catch(() => undefined);
        if (sourceTargetKey) pendingDbkConflictsRef.current.delete(sourceTargetKey);

        const origin = transient.descriptor.origin;
        const externalApi = maybeGetDocBlocksHost()?.external;
        if (externalApi && origin && (origin.kind === 'loose-file' || origin.kind === 'dbk')) {
          try {
            await externalApi.revoke(origin.resourceId);
          } catch {
            // Navigation and renderer teardown also revoke external grants.
          }
        }
        try {
          await removeWorkspace(activeWorkspaceId);
        } catch {
          // The transient registry forgets the entry before provider disposal;
          // a disposal failure must not make a successful move look undone.
        }
        setDescriptorRefreshKey((key) => key + 1);
      } catch (error: unknown) {
        if (destinationProvider && !adoptedDestination) {
          try {
            await getFileSystemProviderV2(destinationProvider)?.dispose();
          } catch {
            // Preserve the move failure as the actionable error.
          }
        }
        throw error;
      }
    },
    [
      activeWorkspaceId,
      adoptRegularDocument,
      closeWelcomeGateway,
      createDocumentTarget,
      documentSession,
      documentSnapshot.targetKey,
      singlePane,
      provider,
      pushHash,
      selectedFile,
      transientMoveDestinations,
    ],
  );

  const handleOpenFolder = useCallback(async () => {
    const requestId = ++navigationRequestRef.current;
    try {
      if (hostSupports('workspaceFolderPicker')) {
        const info = await getDocBlocksHost().workspaces.pickFolder?.();
        if (!info) return; // user cancelled
        if (requestId !== navigationRequestRef.current) return;
        const descriptor: WorkspaceDescriptor = {
          id: info.id,
          name: info.name,
          type: 'host-native',
          rootPath: info.rootPath,
          lastOpened: new Date().toISOString(),
        };
        await saveWorkspace(descriptor);
        if (requestId !== navigationRequestRef.current) return;
        const provider = await createHostFileSystemProvider(info.id, info.name, info.rootPath);
        if (!(await transitionAwayFromDocument(requestId))) return;
        setProvider(provider);
        setActiveWorkspaceId(descriptor.id);
        adoptSelectedDocument(null);
        setSelectedFolder(null);
        setFolderEntries([]);
        pushHash(descriptor.id, null);
        return;
      }

      const nativeProvider = await (await loadNativeFileSystem()).openNativeFolder();
      if (requestId !== navigationRequestRef.current) return;
      const descriptor: WorkspaceDescriptor = {
        id: nativeProvider.id,
        name: nativeProvider.label,
        type: 'native',
        lastOpened: new Date().toISOString(),
      };
      await saveWorkspace(descriptor);
      if (requestId !== navigationRequestRef.current) return;
      if (!(await transitionAwayFromDocument(requestId))) return;
      setProvider(nativeProvider);
      setActiveWorkspaceId(descriptor.id);
      adoptSelectedDocument(null);
      setSelectedFolder(null);
      setFolderEntries([]);
      pushHash(descriptor.id, null);
    } catch {
      // User cancelled or API not supported
    }
  }, [adoptSelectedDocument, pushHash, transitionAwayFromDocument]);

  // A workspace the host deletes along with the app (Android's on-device
  // storage) offers to move its documents into a folder that outlives it.
  const [movingToFolder, setMovingToFolder] = useState(false);
  const handleMoveToFolder = useCallback(async () => {
    const workspaces = maybeGetDocBlocksHost()?.workspaces;
    if (!workspaces?.pickFolder || !provider || !activeWorkspaceId) return;
    if (!deletedWithAppIds.has(activeWorkspaceId)) return;
    const source = provider;
    const sourceWorkspaceId = activeWorkspaceId;
    const file = selectedFile;
    // The shell releases the active provider the moment the folder takes over,
    // and the originals are removed after that; hold it open until then.
    const sourceV2 = getFileSystemProviderV2(source);
    const releaseSource = sourceV2 ? retainFileSystemProvider(sourceV2) : () => undefined;
    setMovingToFolder(true);
    let destinationProvider: FileSystemProvider | null = null;
    let adopted = false;
    try {
      const info = await workspaces.pickFolder();
      if (!info) return;
      const requestId = ++navigationRequestRef.current;
      const descriptor: WorkspaceDescriptor = {
        id: info.id,
        name: info.name,
        type: 'host-native',
        rootPath: info.rootPath,
        lastOpened: new Date().toISOString(),
      };
      await saveWorkspace(descriptor);
      destinationProvider = await createHostFileSystemProvider(info.id, info.name, info.rootPath);
      const destination = destinationProvider;

      // The open document is flushed first and reopened from its new home in
      // the same step, so no edit lands in the copy left behind.
      let copied: readonly FileSystemSnapshotEntry[] = [];
      if (file) {
        const moved = await documentSession.transitionWithLoad(async () => {
          if (requestId !== navigationRequestRef.current) return null;
          copied = await copyWorkspaceContents(source, destination);
          const content = await readProviderText(destination, file);
          if (content === null) throw new Error('The open document did not reach the folder.');
          return { target: createDocumentTarget(destination, descriptor.id, file), content };
        });
        if (!moved) throw new Error('The move was interrupted by another navigation request.');
      } else {
        copied = await copyWorkspaceContents(source, destination);
        if (!(await transitionAwayFromDocument(requestId))) {
          throw new Error('The move was interrupted by another navigation request.');
        }
      }

      adopted = true;
      setProvider(destination);
      setActiveWorkspaceId(descriptor.id);
      setActiveWorkspaceDescriptor(descriptor);
      if (file) adoptRegularDocument(file);
      else adoptSelectedDocument(null);
      setPinnedDocuments((current) =>
        movePinnedDocumentsToWorkspace(current, sourceWorkspaceId, {
          workspaceId: descriptor.id,
          workspaceName: descriptor.name,
        }),
      );
      setSelectedFolder(null);
      setFolderEntries([]);
      setExplorerKey((key) => key + 1);
      pushHash(descriptor.id, file);
      if (file) {
        saveLastState({
          workspaceId: descriptor.id,
          filePath: file,
          view: loadLastState()?.view ?? 'wysiwyg',
        });
      }
      void touchWorkspace(descriptor.id).catch(() => undefined);
      // Launch in the folder from now on, wherever the host keeps that choice.
      await workspaces.setDefault?.(descriptor.id).catch(() => undefined);

      const kept = await removeCopiedEntries(source, copied).catch(() => copied.length);
      setDescriptorRefreshKey((key) => key + 1);
      showToast(
        'success',
        kept === 0
          ? `Your documents are now in ${descriptor.name}.`
          : `Your documents are now in ${descriptor.name}. Some copies changed during the move and also stayed on this device.`,
      );
    } catch (error: unknown) {
      if (destinationProvider && !adopted) {
        await getFileSystemProviderV2(destinationProvider)
          ?.dispose()
          .catch(() => undefined);
      }
      await acknowledge({
        title: 'Your documents were not moved',
        message:
          `They are still on this device. ${error instanceof Error ? error.message : ''}`.trim(),
      });
    } finally {
      releaseSource();
      setMovingToFolder(false);
    }
  }, [
    acknowledge,
    activeWorkspaceId,
    adoptRegularDocument,
    adoptSelectedDocument,
    createDocumentTarget,
    deletedWithAppIds,
    documentSession,
    provider,
    pushHash,
    selectedFile,
    showToast,
    transitionAwayFromDocument,
  ]);

  // A clone finished: the host already registered + persisted the folder,
  // so opening it mirrors the pickFolder success path exactly.
  const handleWorkspaceCloned = useCallback(
    (info: ElectronWorkspaceInfo) => {
      const requestId = ++navigationRequestRef.current;
      void (async () => {
        const descriptor: WorkspaceDescriptor = {
          id: info.id,
          name: info.name,
          type: 'host-native',
          rootPath: info.rootPath,
          lastOpened: new Date().toISOString(),
        };
        await saveWorkspace(descriptor);
        if (requestId !== navigationRequestRef.current) return;
        const cloneProvider = await createHostFileSystemProvider(info.id, info.name, info.rootPath);
        if (!(await transitionAwayFromDocument(requestId))) return;
        setProvider(cloneProvider);
        setActiveWorkspaceId(descriptor.id);
        adoptSelectedDocument(null);
        setSelectedFolder(null);
        setFolderEntries([]);
        pushHash(descriptor.id, null);
      })();
    },
    [adoptSelectedDocument, pushHash, transitionAwayFromDocument],
  );

  // Every "New document" entry point (landing page, shortcut, menu, PWA
  // shortcut, the file list's New File) opens the gallery; createFromGallery
  // acts on its answer. The file list's opens it for its selected folder.
  const handleNewFileIn = useCallback(
    (folder: string) => {
      if (sharedSnapshot) {
        showToast('error', 'Choose a workspace or save a copy before creating documents.');
        return;
      }
      if (provider) setNewDocumentGallery({ folder });
    },
    [provider, sharedSnapshot, showToast],
  );
  // Takes no arguments: it is also wired straight to buttons' onClick.
  const handleNewFile = useCallback(() => handleNewFileIn(''), [handleNewFileIn]);

  /**
   * Create a document from the gallery's choice and open it in Write, with
   * the toolbar's title field focused and its starting name selected, so the
   * first thing typed names it (DocumentTitleField's `naming`). It starts as
   * `Untitled`, or the template's name, numbered past any document already
   * called that. What is typed while it opens goes to that name. Throws when
   * the document cannot be created, so the caller reports it.
   */
  const createAndOpenDocument = useCallback(
    async ({ template, format }: NewDocumentGalleryChoice, folder: string): Promise<void> => {
      if (!provider) return;
      const requestId = ++navigationRequestRef.current;
      const createdRef: { current: EditableShellDocument | null } = { current: null };
      let heading = template.name;
      // The dialog has closed; the title field will not have focus for a
      // while. Hold what is typed meanwhile and give it to the name.
      cancelTypedWhileOpening();
      typedAfterNamingRef.current = '';
      typedWhileOpeningRef.current = startTypedWhileOpening();
      try {
        const transitioned = await documentSession.transitionWithLoad(async () => {
          if (requestId !== navigationRequestRef.current) return null;
          const { path, stem } = await firstFreeDocumentPath(
            provider,
            folder,
            template.name,
            format,
          );
          heading = stem;
          const content = newDocumentMarkdown(template, stem);
          if (format === 'markdown') {
            await createMarkdownFile(provider, path, content);
            createdRef.current = {
              displayPath: path,
              sourcePath: path,
              content,
              outsideIn: null,
              outsideInEditingEnabled: false,
            };
          } else {
            createdRef.current = await createNewOutsideInDocument(
              provider,
              path,
              newFileHtmlOutput(format),
              outsideInRenderRef.current,
              content,
            );
          }
          if (requestId !== navigationRequestRef.current) return null;
          const created = createdRef.current;
          return {
            target: createDocumentTarget(
              provider,
              activeWorkspaceId ?? provider.id,
              created.sourcePath,
              created.outsideIn,
            ),
            content: created.content,
          };
        });
        if (!transitioned) {
          cancelTypedWhileOpening();
          return;
        }
      } catch (error: unknown) {
        cancelTypedWhileOpening();
        throw error;
      }
      const created = createdRef.current;
      if (!created) {
        cancelTypedWhileOpening();
        return;
      }
      notifyWorkspaceChanged(activeWorkspaceId ?? provider.id, created.displayPath);
      rememberNewFileFormat(format);
      adoptSelectedDocument(created);
      setNewDocumentCaret(null);
      if (template.example) cancelTypedWhileOpening();
      setNamingDocument(
        template.example
          ? null
          : {
              path: created.displayPath,
              heading,
              template: template.body !== '',
            },
      );
      // As selecting a document does: only the single-pane layout swaps the
      // file list for the editor.
      if (singlePane) setMobileShowEditor(true);
      setInitialView('wysiwyg');
      setInitialSharedMode(null);
      setExplorerKey((k) => k + 1);
      closeWelcomeGateway();
      if (activeWorkspaceId) {
        pushHash(activeWorkspaceId, created.displayPath);
        saveLastState({
          workspaceId: activeWorkspaceId,
          filePath: created.displayPath,
          view: 'wysiwyg',
        });
      }
    },
    [
      provider,
      adoptSelectedDocument,
      activeWorkspaceId,
      pushHash,
      closeWelcomeGateway,
      createDocumentTarget,
      documentSession,
      notifyWorkspaceChanged,
      rememberNewFileFormat,
      cancelTypedWhileOpening,
      singlePane,
    ],
  );

  const createFromGallery = useCallback(
    async (choice: NewDocumentGalleryChoice, folder: string) => {
      try {
        await createAndOpenDocument(choice, folder);
      } catch (error: unknown) {
        showToast(
          'error',
          error instanceof Error ? error.message : 'Could not create the document.',
        );
      }
    },
    [createAndOpenDocument, showToast],
  );

  /**
   * Naming in the title field is over. When it ended with Enter or Escape
   * and the document kept its name, the caret goes into the document now; a
   * rename has already arranged that for the renamed document (see
   * handleRenameOpenDocument). Leaving the field for somewhere else leaves
   * focus where the person put it.
   */
  const handleNamingDone = useCallback(
    (how: 'enter' | 'escape' | 'blur', typedAfter: string) => {
      const naming = namingDocument;
      setNamingDocument(null);
      if (!naming || how === 'blur') return;
      typedAfterNamingRef.current = typedAfter;
      setNewDocumentCaret(
        (pending) =>
          pending ?? {
            path: naming.path,
            at: naming.template ? 'sample' : 'end',
            retitle: null,
          },
      );
    },
    [namingDocument],
  );

  // Enter or Escape is ending naming. Hold keys until the caret is in the
  // document: a rename reopens it, and typing straight on would be lost.
  const holdKeysAfterNaming = useCallback(() => {
    cancelTypedWhileOpening();
    typedWhileOpeningRef.current = startTypedWhileOpening();
  }, [cancelTypedWhileOpening]);

  // Opening another document ends naming: coming back later must not pull
  // focus into the title field again.
  useEffect(() => {
    if (namingDocument && (!selectedFile || !sameProviderPath(namingDocument.path, selectedFile))) {
      setNamingDocument(null);
    }
  }, [namingDocument, selectedFile]);

  const handleNewFolder = useCallback(async () => {
    if (!provider) return;
    const name = await promptForText({
      title: 'New folder',
      label: 'Folder name',
      initialValue: 'Untitled folder',
      confirmLabel: 'Create',
    });
    if (!name) return;
    const folderName = name.trim();
    if (!folderName || /[\\/]/.test(folderName)) {
      showToast('error', 'Use a folder name without slashes.');
      return;
    }
    const path = `/${folderName}`;
    try {
      const providerV2 = getFileSystemProviderV2(provider);
      if (providerV2) {
        await providerV2.createDirectory(parseWorkspacePath(path), { mode: 'create' });
      } else {
        if (await providerEntryExists(provider, path)) {
          throw new Error('A file or folder with that name already exists.');
        }
        await provider.createDirectory(path);
      }
    } catch (error: unknown) {
      const message =
        error instanceof FsError && error.code === 'already-exists'
          ? 'A file or folder with that name already exists.'
          : error instanceof Error
            ? error.message
            : 'Could not create the folder.';
      showToast('error', message);
      return;
    }
    adoptSelectedDocument(null);
    setSelectedFolder(path);
    setFolderEntries([]);
    setExplorerKey((key) => key + 1);
    closeWelcomeGateway();
    if (activeWorkspaceId) pushHash(activeWorkspaceId, null);
    if (singlePane) setMobileShowEditor(true);
  }, [
    provider,
    adoptSelectedDocument,
    promptForText,
    showToast,
    closeWelcomeGateway,
    activeWorkspaceId,
    pushHash,
    singlePane,
  ]);

  // Manifest shortcut "New document" launches `/?action=new` (installed
  // PWA jump list). Handled once the first workspace/provider is ready,
  // then stripped from the URL so a reload doesn't re-trigger it.

  // Find needs a mounted text editor -- not the empty state, the generated
  // catalog page, or an image.
  const canFind =
    selectedFile !== null &&
    mediaProvider !== null &&
    selectedManagedOutput !== 'catalog-html' &&
    selectedImage === undefined;
  const canFindRef = useRef(canFind);
  canFindRef.current = canFind;

  // Both only open or refocus, never toggle, so a key that also reaches a
  // native menu accelerator cannot close what it just opened.
  const { ensure: ensureWorkspaceIndex } = workspaceIndex;
  const openQuickOpen = useCallback(() => {
    ensureWorkspaceIndex();
    setQuickOpenOpen(true);
    setQuickOpenFocusRequest((request) => request + 1);
  }, [ensureWorkspaceIndex]);
  /** Show the search pane, moving to its field when `focus`. */
  const showWorkspaceSearch = useCallback(
    (focus: boolean) => {
      ensureWorkspaceIndex();
      if (singlePane) setMobileShowEditor(false);
      else if (sidebarPreference === 'collapsed') updateSidebarPreference('pinned');
      setSidebarView('search');
      setSearchMounted(true);
      if (focus) setSearchFocusRequest((request) => request + 1);
    },
    [ensureWorkspaceIndex, singlePane, sidebarPreference, updateSidebarPreference],
  );
  const openWorkspaceSearch = useCallback(() => showWorkspaceSearch(true), [showWorkspaceSearch]);
  const [inlineSearch, setInlineSearch] = useState(false);
  const homeSearch = useMemo(
    () => ({
      store: searchTextStore,
      input(text: string) {
        searchTextStore.set(text);
        setInlineSearch(Boolean(text.trim()));
        if (!text.trim()) return;
        ensureWorkspaceIndex();
        handleSearchAllWorkspacesChange(true);
        setSidebarView('files');
      },
      submit() {
        showWorkspaceSearch(true);
      },
    }),
    [searchTextStore, ensureWorkspaceIndex, handleSearchAllWorkspacesChange, showWorkspaceSearch],
  );
  /**
   * The header's Search button: shows search, or the files again when search
   * already shows there. A hidden sidebar (a phone drawer that is closed, a
   * collapsed split view) cannot be showing it, so there it always opens.
   */
  const toggleWorkspaceSearch = useCallback(() => {
    const sidebarShown = singlePane ? !mobileShowEditor : sidebarPreference !== 'collapsed';
    if (sidebarShown && searchMounted && sidebarView === 'search') setSidebarView('files');
    else openWorkspaceSearch();
  }, [
    singlePane,
    mobileShowEditor,
    sidebarPreference,
    searchMounted,
    sidebarView,
    openWorkspaceSearch,
  ]);
  const canBrowseWorkspace =
    provider !== null && activeWorkspaceId !== null && workspaceIndexMode !== 'off';

  // One capture listener for every shell shortcut; see keyboard-shortcuts.ts
  // for what is bound and which keys Squisq owns.
  const shortcutHandlers: ShellShortcutHandlers = useMemo(
    () => ({
      save: saveActiveDocument,
      // Claimed only while a document can be searched, so Ctrl+F on the empty
      // state still reaches the browser's own page search.
      ...(canFind ? { find: openFind } : {}),
      ...(canBrowseWorkspace
        ? { 'quick-open': openQuickOpen, 'workspace-search': openWorkspaceSearch }
        : {}),
      'new-document': () => void handleNewFile(),
      'new-folder': () => void handleNewFolder(),
      shortcuts: openKeyboardShortcuts,
      'toggle-sidebar': () => {
        // A collapsed split view runs single-pane, so restore it before the
        // drawer branch below; otherwise the key could never dock it again.
        if (canRestoreSplitView) {
          updateSidebarPreference('pinned');
          return;
        }
        if (singlePane) {
          setMobileShowEditor((showingEditor) => !showingEditor);
          return;
        }
        // Collapse as the resizer does: single-pane, showing the document.
        updateSidebarPreference('collapsed');
        setMobileShowEditor(true);
      },
      'focus-files': () => {
        // Reveal the tree first — focusing a hidden pane would do nothing.
        if (singlePane) setMobileShowEditor(false);
        setSidebarView('files');
        window.requestAnimationFrame(() => {
          const tree = document.querySelector<HTMLElement>('.db-tree');
          // The tree uses a roving tabindex, so prefer the row it considers
          // focused; falling back to the first row would move the user's place.
          const target =
            tree?.querySelector<HTMLElement>('.db-tree-row[tabindex="0"]') ??
            tree?.querySelector<HTMLElement>('.db-tree-row');
          target?.focus();
        });
      },
      // Registered ONLY while the drawer is open. useShellShortcuts claims an
      // event as soon as a handler exists for it, so an always-present
      // Escape handler would swallow Escape from every menu and dialog in the
      // app even when there was no drawer to close. While it is registered it
      // runs before Dialog's own listener, so it closes an open dialog first.
      ...(singlePane && !mobileShowEditor
        ? {
            'close-overlay': () => {
              if (dismissTopmostDialog()) return;
              if (compactWelcomeShown) closeWelcomeGateway();
              else setMobileShowEditor(true);
            },
          }
        : {}),
    }),
    [
      canFind,
      openFind,
      canBrowseWorkspace,
      openQuickOpen,
      openWorkspaceSearch,
      saveActiveDocument,
      handleNewFile,
      handleNewFolder,
      openKeyboardShortcuts,
      singlePane,
      mobileShowEditor,
      compactWelcomeShown,
      closeWelcomeGateway,
      canRestoreSplitView,
      updateSidebarPreference,
    ],
  );
  useShellShortcuts(shortcutHandlers, layoutMode);
  useEffect(
    () =>
      maybeGetDocBlocksHost()?.lifecycle?.onBack?.(() => {
        if (dismissTopmostDialog()) return true;
        if (compactWelcomeShown) {
          closeWelcomeGateway();
          return true;
        }
        const escape = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        (document.activeElement ?? document.body).dispatchEvent(escape);
        if (escape.defaultPrevented) return true;
        if (singlePane && !mobileShowEditor) {
          setMobileShowEditor(true);
          return true;
        }
        if (window.history.length > 1) {
          window.history.back();
          return true;
        }
        return false;
      }),
    [singlePane, mobileShowEditor, compactWelcomeShown, closeWelcomeGateway],
  );

  const actionNewHandledRef = useRef(false);
  useEffect(() => {
    if (!provider || actionNewHandledRef.current) return;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') !== 'new') return;
    actionNewHandledRef.current = true;
    params.delete('action');
    const query = params.toString();
    window.history.replaceState(
      null,
      '',
      window.location.pathname + (query ? `?${query}` : '') + window.location.hash,
    );
    void handleNewFile();
  }, [provider, handleNewFile]);

  const handleRevealWorkspace = useCallback(async () => {
    const shell = maybeGetDocBlocksHost()?.shell;
    if (!hostSupports('revealInFileManager') || !shell?.revealInFolder || !activeWorkspaceId) {
      return;
    }
    const ws = await getWorkspace(activeWorkspaceId);
    if (ws?.type === 'host-native' && ws.rootPath) {
      await shell.revealInFolder(ws.id);
    }
  }, [activeWorkspaceId]);

  const handleOpenWorkspaceFolder = useCallback(() => {
    const shell = maybeGetDocBlocksHost()?.shell;
    if (!hostSupports('openWorkspaceFolder') || !shell?.openWorkspaceFolder || !nativeWorkspaceId) {
      return;
    }
    void shell.openWorkspaceFolder(nativeWorkspaceId).catch((error: unknown) => {
      showToast(
        'error',
        error instanceof Error ? error.message : 'Could not open this workspace folder.',
      );
    });
  }, [nativeWorkspaceId, showToast]);

  // Subscribe to native menu commands. Hosts without a menu bar never emit any.
  useEffect(() => {
    const host = maybeGetDocBlocksHost();
    if (!hostSupports('menuCommands') || !host?.onMenuCommand) return;
    return host.onMenuCommand((cmd) => {
      switch (cmd) {
        case 'file:new':
          handleNewFile();
          break;
        case 'file:openFolder':
          handleOpenFolder();
          break;
        case 'file:revealWorkspace':
          handleRevealWorkspace();
          break;
        case 'edit:find':
          if (canFindRef.current) openFind();
          break;
        case 'git:commit':
          if (gitRef.current.repo) gitRef.current.openDialog({ kind: 'commit' });
          break;
        case 'git:push':
          if (gitRef.current.repo) void gitRef.current.push();
          break;
        case 'git:pull':
          if (gitRef.current.repo) void gitRef.current.pull();
          break;
        case 'git:fetch':
          if (gitRef.current.repo) void gitRef.current.fetchRemote();
          break;
        case 'git:newBranch':
          if (gitRef.current.repo) {
            gitRef.current.openDialog({ kind: 'branches', createFocus: true });
          }
          break;
        case 'git:switchBranch':
          if (gitRef.current.repo) gitRef.current.openDialog({ kind: 'branches' });
          break;
        case 'git:history':
          if (gitRef.current.repo) gitRef.current.openDialog({ kind: 'history' });
          break;
        case 'git:clone':
          if (gitRef.current.available) gitRef.current.openDialog({ kind: 'clone' });
          break;
        case 'git:openOnRemote':
          gitRef.current.openOnRemote();
          break;
        case 'git:createPullRequest':
          if (gitRef.current.repo) void gitRef.current.createPullRequest();
          break;
        case 'help:viewOnGitHub':
          void host.shell?.openExternal('https://github.com/bendyline/docblocks');
          break;
        case 'help:checkForUpdates':
          host.updater?.checkForUpdates().catch(() => {
            // errors surface via updater.onStatus
          });
          break;
        case 'help:about':
          void (async () => {
            const version =
              (await host.updater?.getVersion()) ?? getHostEnvironment()?.appVersion ?? 'unknown';
            // Deliberately a dialog, not a toast: the user asked to see this
            // and a version string they cannot read twice is useless.
            await acknowledge({ title: 'About DocBlocks', message: `DocBlocks ${version}` });
          })();
          break;
        default:
          break;
      }
    });
  }, [handleNewFile, handleOpenFolder, handleRevealWorkspace, acknowledge, openFind]);

  // OS open-file / deep-link handling lives after the container helpers it
  // depends on -- see the `openTransient` + onOpenRequest effect below.

  const handleSelect = useCallback(
    async (
      path: string,
      kind: 'file' | 'directory',
      createWikiArticle = false,
      openAs?: DocumentOpenView,
    ) => {
      if (!provider || !activeWorkspaceId) return;
      const requestId = ++navigationRequestRef.current;

      if (kind === 'directory') {
        if (!(await transitionAwayFromDocument(requestId))) return;
        if (requestId !== navigationRequestRef.current) return;
        adoptSelectedDocument(null);
        setSelectedFolder(path);
        const entries = await readProviderDirectory(provider, path);
        if (requestId !== navigationRequestRef.current) return;
        setFolderEntries(entries);
        pushPageHash(activeWorkspaceId, { kind: 'folder', path });
      } else {
        // Already open: stay on it. Loading it again shows the same text, but
        // ends its undo history and discards what its panels hold, such as
        // pictures an AI request just drew. A change made outside the app
        // arrives through the file watcher, not through this click. Taking
        // the request number above still cancels a navigation in flight.
        const openFile = selectedFileRef.current;
        if (!createWikiArticle && openFile !== null && sameProviderPath(openFile, path)) {
          closeWelcomeGateway();
          if (singlePane) setMobileShowEditor(true);
          return;
        }
        const stopOpeningNotice = trackOpening(path);
        try {
          let openedDocument: EditableShellDocument | null = null;
          // Whether the failure was reading the new document, rather than
          // saving the one being left.
          let loadFailed = false;
          try {
            const transitioned = await documentSession.transitionWithLoad(async () => {
              if (requestId !== navigationRequestRef.current) return null;
              if (createWikiArticle) {
                if (
                  await ensureShellWikiArticle(
                    provider,
                    parseWorkspacePath(path),
                    defaultNewFileFormat,
                    outsideInRenderRef.current,
                  )
                ) {
                  notifyWorkspaceChanged(activeWorkspaceId, path);
                }
                if (requestId !== navigationRequestRef.current) return null;
              }
              try {
                openedDocument = await loadEditableShellDocument(
                  provider,
                  path,
                  outsideInRenderRef.current,
                );
              } catch (error: unknown) {
                loadFailed = true;
                throw error;
              }
              if (requestId !== navigationRequestRef.current || openedDocument === null)
                return null;
              return {
                target: createDocumentTarget(
                  provider,
                  activeWorkspaceId,
                  openedDocument.sourcePath,
                  openedDocument.outsideIn,
                ),
                content: openedDocument.content,
              };
            });
            if (!transitioned) return;
          } catch (error: unknown) {
            if (loadFailed) {
              // A superseded open has nothing to report.
              if (requestId !== navigationRequestRef.current) return;
              const name = titleForSelectedFile(path, undefined, undefined, false) || path;
              showToast('error', openFailureText(error, name, workspaceLocation));
              return;
            }
            showToast(
              'error',
              error instanceof Error ? error.message : 'Could not switch documents.',
            );
            return;
          }
          if (requestId !== navigationRequestRef.current) return;
          if (!openedDocument) return;
          // A first open of a rendered file creates its Markdown companion.
          if ((openedDocument as EditableShellDocument).outsideIn) {
            notifyWorkspaceChanged(activeWorkspaceId, path);
          }
          adoptSelectedDocument(openedDocument);
          setSelectedFolder(null);
          setFolderEntries([]);
          setInitialView(openAs?.view ?? 'wysiwyg');
          setInitialSharedMode(openAs?.sharedMode ?? null);
          closeWelcomeGateway();
          pushHash(activeWorkspaceId, path);
          // A reload comes back to Write, wherever this one opened.
          saveLastState({ workspaceId: activeWorkspaceId, filePath: path, view: 'wysiwyg' });
          if (singlePane) setMobileShowEditor(true);
        } finally {
          stopOpeningNotice();
        }
      }
    },
    [
      provider,
      activeWorkspaceId,
      pushHash,
      pushPageHash,
      singlePane,
      closeWelcomeGateway,
      adoptSelectedDocument,
      createDocumentTarget,
      documentSession,
      notifyWorkspaceChanged,
      transitionAwayFromDocument,
      showToast,
      trackOpening,
      defaultNewFileFormat,
      workspaceLocation,
    ],
  );

  /**
   * Show one of the shell's own pages. Leaving a document goes through the
   * session exactly as opening a folder does, so nothing typed is lost.
   */
  const showShellRoute = useCallback(
    async (route: ShellRoute) => {
      if (!provider || !activeWorkspaceId) return;
      if (route.kind === 'folder') {
        await handleSelect(route.path, 'directory');
        // From the list of places, a folder's page is the point: show it on a phone too.
        closeWelcomeGateway();
        if (singlePane) setMobileShowEditor(true);
        return;
      }
      const requestId = ++navigationRequestRef.current;
      if (!(await transitionAwayFromDocument(requestId))) return;
      if (requestId !== navigationRequestRef.current) return;
      adoptSelectedDocument(null);
      setSelectedFolder(null);
      setFolderEntries([]);
      setShellPage(route);
      pushPageHash(activeWorkspaceId, route);
      closeWelcomeGateway();
      if (singlePane) setMobileShowEditor(true);
    },
    [
      provider,
      activeWorkspaceId,
      handleSelect,
      closeWelcomeGateway,
      singlePane,
      transitionAwayFromDocument,
      adoptSelectedDocument,
      pushPageHash,
    ],
  );
  const showShellRouteRef = useRef(showShellRoute);
  showShellRouteRef.current = showShellRoute;

  // A page route from startup or Back/Forward, once its workspace is open.
  useEffect(() => {
    if (!pendingShellRoute || !provider || activeWorkspaceId !== pendingShellRoute.workspaceId) {
      return;
    }
    setPendingShellRoute(null);
    void showShellRouteRef.current(pendingShellRoute.route);
  }, [pendingShellRoute, provider, activeWorkspaceId]);

  const today = useToday();
  const workspaceTasks = useWorkspaceTasks(
    workspaceIndex.index,
    activeWorkspaceId ?? '',
    workspaceIndex.status.generation,
  );
  const kindFoldersRef = useRef(workspaceTasks.kindFolders);
  kindFoldersRef.current = workspaceTasks.kindFolders;
  /** The workspace's last-edited documents, for its landing when nothing is open. */
  const recentlyEditedHere = useMemo(
    () => recentDocuments(workspaceTasks.documents),
    [workspaceTasks.documents],
  );
  /** Which folders the index knows to be empty, so the file tree can leave off their chevrons. */
  const indexedFolderContents = useMemo(
    () =>
      workspaceIndex.index
        ? indexFolderContents(workspaceIndex.index, hiddenOutputPaths)
        : undefined,
    // `generation` is the index's own change signal; its getters are stable within one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceIndex.index, workspaceIndex.status.generation, hiddenOutputPaths],
  );
  /** The open workspace when an OS request arrives (see fileIncomingShare). */
  const openWorkspaceRef = useRef({ workspaceId: activeWorkspaceId });
  openWorkspaceRef.current = { workspaceId: activeWorkspaceId };
  const shellPagesAvailable =
    provider !== null &&
    activeWorkspaceId !== null &&
    workspaceIndexMode !== 'off' &&
    getTransientWorkspace(activeWorkspaceId) === null;

  /**
   * How tasks reach their files. The open document changes through its
   * session (so the editor shows it), moves go through the file tree's own
   * rename (so the session, pins, history and listings follow), and anything
   * else goes straight to storage with a conditional write.
   */
  const taskGateway = useMemo<TaskGateway | null>(() => {
    if (!provider || !getFileSystemProviderV2(provider)) return null;
    const storage = createProviderTaskGateway(provider);
    const openSource = selectedSourceFile ?? selectedFile;
    const isOpen = (path: string) => openSource !== null && sameProviderPath(openSource, path);
    return {
      ...storage,
      read: (path) =>
        isOpen(path) ? Promise.resolve(documentSession.getSnapshot().content) : storage.read(path),
      async rewrite(path, transform) {
        if (!isOpen(path)) return storage.rewrite(path, transform);
        // Conditional, like the storage path: a transform can wait on I/O (an
        // Ask edit keeps a version first), and typing or a merged change made
        // meanwhile must not be overwritten. Redo it once on the new text.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const current = documentSession.getSnapshot().content;
          const next = await transform(current);
          if (documentSession.getSnapshot().content !== current) continue;
          if (next !== current) await documentSession.replaceContent(next);
          return;
        }
        throw new Error('It changed while this was being done. Try again.');
      },
      async move(oldPath, newPath) {
        const explorer = explorerRef.current;
        const from = `/${parseWorkspacePath(oldPath)}`;
        const to = `/${parseWorkspacePath(newPath)}`;
        if (explorer) await explorer.renameEntry(from, to, 'file');
        else await storage.move(from, to);
      },
    };
  }, [provider, selectedFile, selectedSourceFile, documentSession]);

  const pageActions = useMemo(() => {
    if (!taskGateway || !provider || !activeWorkspaceId || !shellPagesAvailable) return null;
    const storage = getFileSystemProviderV2(provider);
    if (!storage) return null;
    const workspaceId = activeWorkspaceId;
    const watching = storage.capabilities.watch;
    let treeRefresh: ReturnType<typeof setTimeout> | null = null;
    return createPageActions({
      gateway: taskGateway,
      storage,
      kindFolders: () => kindFoldersRef.current,
      documentPaths: () =>
        workspaceIndexRef.current?.getDocuments().map((document) => document.path) ?? [],
      today: () => localDateOf(new Date()),
      now: () => new Date(),
      confirmDelete: confirmDeleteEntry,
      ...(recoverable ? { recycle: (path: string) => moveToRecovery(provider, path, 'file') } : {}),
      report: showToast,
      changed: (path) => {
        notifyWorkspaceChanged(workspaceId, path);
        if (watching) return;
        // Storage that cannot report its own changes: re-read the tree once a burst settles.
        if (treeRefresh !== null) clearTimeout(treeRefresh);
        treeRefresh = setTimeout(() => {
          treeRefresh = null;
          void explorerRef.current?.refresh();
        }, 150);
      },
      openDocument: (path) => void handleSelect(path, 'file'),
      openFolder: (path) => void showShellRouteRef.current({ kind: 'folder', path }),
      // Before an edit Ask proposed, the document's text is kept as a version
      // in its companion folder, the same place the editor keeps them, even
      // where saving versions automatically is turned off.
      ...(allowVersioning
        ? {
            keepVersion: (path: string, source: string) =>
              keepDocumentVersion(provider, path, source),
          }
        : {}),
    });
  }, [
    allowVersioning,
    taskGateway,
    provider,
    activeWorkspaceId,
    shellPagesAvailable,
    recoverable,
    confirmDeleteEntry,
    showToast,
    notifyWorkspaceChanged,
    handleSelect,
  ]);

  const shellNavItems = useMemo<readonly ShellNavItem[]>(() => {
    if (!shellPagesAvailable) return [];
    const items: ShellNavItem[] = [
      { key: 'home', label: 'Home', icon: 'home', route: { kind: 'home' } },
    ];
    const { kindFolders, items: tasks, documents } = workspaceTasks;
    if (kindFoldersOf(kindFolders, 'tasks').length > 0 || tasks.length > 0) {
      const sections = sectionTasks(tasks, today);
      const due = sections.overdue.length + sections.today.length;
      items.push({
        key: 'tasks',
        label: 'Tasks',
        icon: 'tasks',
        route: { kind: 'tasks' },
        count: due,
        countLabel: due === 1 ? '1 due now' : `${due} due now`,
      });
    }
    if (ai) {
      items.push({ key: 'ask', label: 'Ask', icon: 'ask', route: { kind: 'ask' } });
    }
    for (const folder of kindFolders) {
      // Tasks folders are behind Tasks, and chats behind Ask.
      if (folder.settings.kind === 'tasks' || folder.settings.kind === 'chats') continue;
      const label = folder.path.slice(folder.path.lastIndexOf('/') + 1) || 'Workspace';
      const waiting =
        folder.settings.kind === 'unfiled'
          ? documents.filter((document) => document.path.startsWith(`${folder.path}/`)).length
          : undefined;
      items.push({
        key: `folder:${folder.path}`,
        label,
        icon: folder.settings.kind,
        route: { kind: 'folder', path: `/${folder.path}` },
        ...(waiting !== undefined
          ? { count: waiting, countLabel: waiting === 1 ? '1 waiting' : `${waiting} waiting` }
          : {}),
      });
    }
    return items;
  }, [shellPagesAvailable, workspaceTasks, today, ai]);

  /** The selected folder, when it is a folder that says what it is. */
  const selectedFolderKind = useMemo(() => {
    if (selectedFolder === null || selectedFile !== null) return null;
    let canonical;
    try {
      canonical = parseWorkspacePath(selectedFolder);
    } catch {
      return null;
    }
    const nearest = kindFolderFor(workspaceTasks.kindFolders, canonical, true);
    return nearest && nearest.path === canonical ? nearest : null;
  }, [selectedFolder, selectedFile, workspaceTasks.kindFolders]);
  /** The folder page showing in the main pane. Chats have Ask as their page instead. */
  const selectedKindFolder =
    selectedFolderKind && selectedFolderKind.settings.kind !== 'chats' ? selectedFolderKind : null;
  // Opening a chats folder opens Ask, where its chats are listed beside the
  // conversation. Without AI there is no Ask, so it lists as any folder does.
  const chatsFolderShowsAsk = ai !== undefined && selectedFolderKind?.settings.kind === 'chats';

  const currentNavKey = shellPage
    ? shellPage.kind
    : chatsFolderShowsAsk
      ? 'ask'
      : selectedKindFolder && selectedKindFolder.settings.kind !== 'tasks'
        ? `folder:${selectedKindFolder.path}`
        : selectedKindFolder
          ? 'tasks'
          : null;

  // What the open workspace looks like from Home, kept on this device so the
  // other workspaces' pages can show it while it is closed. Only a settled
  // index is digested: a half-read workspace would hide tasks it has not reached.
  const activeHomeDigest = useMemo(() => {
    if (!shellPagesAvailable || !activeWorkspaceId) return null;
    const status = workspaceIndex.status;
    if (status.phase !== 'ready' || status.upgrading || status.truncated) return null;
    const now = new Date();
    return projectHomeDigest({
      workspaceId: activeWorkspaceId,
      kindFolders: workspaceTasks.kindFolders,
      documents: workspaceTasks.documents,
      items: workspaceTasks.items,
      today,
      now,
    });
  }, [shellPagesAvailable, activeWorkspaceId, workspaceIndex.status, workspaceTasks, today]);
  const homeDigestSources = useMemo<HomeDigestSources>(
    () => ({
      async listWorkspaces() {
        const electron = hostSupports('nativeWorkspaces');
        return (await listWorkspaces())
          .filter((workspace) =>
            electron ? workspace.type === 'host-native' : workspace.type !== 'host-native',
          )
          .filter((workspace) => workspace.type !== 'transient')
          .map((workspace) => ({ id: workspace.id, name: workspace.name }));
      },
      async openSilently(workspaceId) {
        const workspace = await getWorkspace(workspaceId);
        if (!workspace) throw new Error('That workspace is no longer on this device.');
        let opened: FileSystemProvider | null = null;
        if (workspace.type === 'indexeddb') {
          opened = await createIndexedDbFileSystemProvider(workspace.id, workspace.name);
        } else if (workspace.type === 'native') {
          // A browser folder is read while the browser still allows it; asking
          // again never happens in the background, only from a click.
          opened = await (
            await loadNativeFileSystem()
          ).restoreNativeFolder(workspace.id, { prompt: false });
          if (!opened) return null;
        } else if (workspace.type === 'host-native' && hostSupports('nativeWorkspaces')) {
          opened = await createHostProviderFromWorkspace(workspace);
        }
        if (!opened) throw new Error(`${workspace.name} could not be opened here.`);
        const provider = opened;
        return {
          provider,
          release: async () => {
            await getFileSystemProviderV2(provider)?.dispose();
          },
        };
      },
    }),
    [],
  );
  const homeDigests = useHomeDigests({
    enabled: shellPagesAvailable,
    activeWorkspaceId,
    activeDigest: activeHomeDigest,
    refreshOthers: shellPage !== null,
    sources: homeDigestSources,
  });
  const otherWorkspaces = homeDigests.summaries;
  const amendHomeDigest = homeDigests.amend;
  const refreshHomeDigest = homeDigests.refresh;

  // Workspaces whose folder is gone, as the host finds them now; none where it cannot tell.
  const listMissingWorkspaces = useCallback(async (): Promise<ReadonlySet<string>> => {
    if (!hostSupports('nativeWorkspaces')) return new Set();
    try {
      return new Set((await getDocBlocksHost().workspaces.listMissing?.()) ?? []);
    } catch {
      return new Set();
    }
  }, []);

  // The other workspaces' indexes, for search over all of them: listed once
  // search is open (to offer All workspaces), opened only while it shows with
  // All workspaces on, and released a minute after. A workspace whose folder
  // is gone is left out: there is nothing to search, nor to report unsearched.
  const keepsWorkspaceIndex = useCallback(
    (workspaceId: string) => keepsSearchIndex(searchIndexChoices, workspaceId),
    [searchIndexChoices],
  );
  const searchWorkspaceSources = useMemo<OtherWorkspaceSources>(
    () => ({
      async listWorkspaces() {
        const [workspaces, missing] = await Promise.all([
          homeDigestSources.listWorkspaces(),
          listMissingWorkspaces(),
        ]);
        return workspaces.filter((workspace) => !missing.has(workspace.id));
      },
      openSilently: homeDigestSources.openSilently,
    }),
    [homeDigestSources, listMissingWorkspaces],
  );
  const searchingHome = shellPage?.kind === 'home' && inlineSearch && sidebarView !== 'search';
  const otherWorkspaceIndexes = useOtherWorkspaceIndexes({
    listing: (searchMounted || searchingHome) && canBrowseWorkspace,
    enabled:
      (searchingHome || (searchMounted && sidebarView === 'search')) &&
      searchAllWorkspaces &&
      canBrowseWorkspace,
    activeWorkspaceId,
    sources: searchWorkspaceSources,
    worker: workspaceIndexWorker ?? null,
    embedder: workspaceEmbedder,
    persist: keepsWorkspaceIndex,
    listKey: descriptorRefreshKey,
  });
  const otherWorkspaceIndexesRef = useRef(otherWorkspaceIndexes);
  otherWorkspaceIndexesRef.current = otherWorkspaceIndexes;
  const searchScope = useMemo(
    () => ({
      all: searchAllWorkspaces,
      onAllChange: handleSearchAllWorkspacesChange,
      workspaceName: activeWorkspaceLabel ?? 'This workspace',
      others: otherWorkspaceIndexes,
    }),
    [
      searchAllWorkspaces,
      handleSearchAllWorkspacesChange,
      activeWorkspaceLabel,
      otherWorkspaceIndexes,
    ],
  );

  /**
   * Storage for any workspace on this device: the open one's own, or one
   * opened for the call and released after. Read through a ref: callers run
   * after awaits, when the workspace that was open may have changed.
   */
  const acquireWorkspaceProviderRef = useRef<
    | ((
        document: PinnedDocument,
        folderAccess?: FolderAccess,
      ) => Promise<PinnedDocumentProviderAccess>)
    | null
  >(null);
  /**
   * `folderAccess` is `'silent'` for callers that do not run from a click
   * (saving an answer when it finishes): a browser folder whose access lapsed
   * is then reported unavailable rather than asked for.
   */
  const withWorkspaceStorage = useCallback(
    async <T,>(
      workspaceId: string,
      run: (storage: FileSystemProvider) => Promise<T>,
      folderAccess: FolderAccess = 'prompt',
    ): Promise<{ readonly result: T } | { readonly unavailable: string | null }> => {
      const acquire = acquireWorkspaceProviderRef.current;
      if (!acquire) return { unavailable: null };
      const access = await acquire({ workspaceId, workspaceName: '', path: '' }, folderAccess);
      if (access.kind !== 'ready') {
        return { unavailable: access.kind === 'unavailable' ? access.workspace.name : null };
      }
      try {
        return { result: await run(access.provider) };
      } finally {
        if (access.owned) {
          await Promise.resolve(getFileSystemProviderV2(access.provider)?.dispose()).catch(
            () => undefined,
          );
        }
      }
    },
    [],
  );

  /**
   * A task from another workspace's digest, ticked on Home or the Tasks page:
   * finished (or reopened) on that workspace's storage, then shown from an
   * amended digest. Pins and recent documents follow a task that moved.
   */
  const toggleTaskInWorkspace = useCallback(
    async (item: TaskItem) => {
      const title = `“${item.title.length > 60 ? `${item.title.slice(0, 59)}…` : item.title}”`;
      const doing = item.done ? `reopen ${title}` : `finish ${title}`;
      const name =
        otherWorkspaces.find((summary) => summary.workspaceId === item.workspaceId)?.name ??
        'that workspace';
      try {
        const outcome = await withWorkspaceStorage(item.workspaceId, (storage) =>
          toggleTaskElsewhere(storage, item, localDateOf(new Date())),
        );
        if (!('result' in outcome)) {
          showToast(
            'error',
            outcome.unavailable === null
              ? `Couldn't ${doing}. “${name}” is no longer on this device.`
              : `Couldn't ${doing}. DocBlocks couldn't open “${outcome.unavailable}”: open it, then try again.`,
          );
          return;
        }
        const change = outcome.result;
        const now = new Date();
        amendHomeDigest(item.workspaceId, (digest) =>
          amendDigestAfterToggle(digest, item, change, localDateOf(now), now),
        );
        if (change.path !== item.path) {
          setPinnedDocuments((current) =>
            relocatePinnedDocuments(current, item.workspaceId, item.path, change.path),
          );
          relocateRecentDocuments(item.workspaceId, item.path, change.path);
        }
        if (change.next) showToast('success', `Done. ${title} comes round again.`);
      } catch (error: unknown) {
        showToast('error', `Couldn't ${doing}. ${describeActionError(error)}`);
      }
    },
    [otherWorkspaces, withWorkspaceStorage, amendHomeDigest, showToast],
  );

  /** Another workspace, from Home's list of them, opened at its own Home. */
  const openWorkspaceHome = useCallback(
    async (workspaceId: string) => {
      const name =
        otherWorkspaces.find((summary) => summary.workspaceId === workspaceId)?.name ??
        'that workspace';
      const requestId = ++navigationRequestRef.current;
      let opened: FileSystemProvider | null = null;
      try {
        opened = await openFromIds(workspaceId, null, false, undefined, requestId);
      } catch {
        opened = null;
      }
      // A later click or link took over: it is that one's to show.
      if (requestId !== navigationRequestRef.current) return;
      if (opened) {
        setPendingShellRoute({ workspaceId, route: { kind: 'home' } });
        return;
      }
      showToast(
        'error',
        `DocBlocks couldn't open “${name}”. It may have been moved or removed, or need access granted again.`,
      );
    },
    [otherWorkspaces, openFromIds, showToast],
  );

  /**
   * Another workspace read again for Home, from a click: a browser folder
   * whose access lapsed is asked for here, which a background read never may.
   */
  const readWorkspaceAgain = useCallback(
    async (workspaceId: string) => {
      const name =
        otherWorkspaces.find((summary) => summary.workspaceId === workspaceId)?.name ??
        'that workspace';
      try {
        const outcome = await withWorkspaceStorage(workspaceId, async () => undefined);
        if (!('result' in outcome)) {
          showToast(
            'error',
            outcome.unavailable === null
              ? `“${name}” is no longer on this device.`
              : `DocBlocks couldn't open “${outcome.unavailable}”. It may have been moved or removed, or access wasn't allowed.`,
          );
          return;
        }
      } catch (error: unknown) {
        showToast('error', `Couldn't read “${name}”. ${describeActionError(error)}`);
        return;
      }
      refreshHomeDigest(workspaceId);
    },
    [otherWorkspaces, withWorkspaceStorage, refreshHomeDigest, showToast],
  );

  /**
   * Every workspace on this device and its folders, for choosing where
   * something goes. The open workspace answers from its index; another is
   * read when the picker opens it, its kind folders taken from its digest.
   */
  const workspaceFolderSource = useMemo<WorkspaceFolderSource | null>(() => {
    if (!activeWorkspaceId) return null;
    const unreadable = "DocBlocks couldn't read its folders.";
    return {
      workspaces: [
        { id: activeWorkspaceId, name: activeWorkspaceDescriptor?.name ?? 'Workspace' },
        ...otherWorkspaces.map((summary) => ({ id: summary.workspaceId, name: summary.name })),
      ],
      listFolders(workspaceId) {
        const index = workspaceIndexRef.current;
        if (workspaceId === activeWorkspaceId && index && index.workspaceId === workspaceId) {
          const kinds = new Map(
            kindFoldersRef.current.map((folder) => [folder.path as string, folder.settings.kind]),
          );
          return {
            status: 'ready',
            folders: index
              .getDirectories()
              .filter((path) => path !== '')
              .map((path) => ({ path, kind: kinds.get(path) ?? null })),
            partial: !index.getStatus().listed,
          };
        }
        const digest = otherWorkspaces.find(
          (summary) => summary.workspaceId === workspaceId,
        )?.digest;
        const kinds = new Map((digest?.folders ?? []).map((folder) => [folder.path, folder.kind]));
        return withWorkspaceStorage(workspaceId, (storage) => listProviderFolders(storage)).then(
          (outcome) =>
            'result' in outcome
              ? {
                  status: 'ready' as const,
                  folders: outcome.result.paths.map((path) => ({
                    path,
                    kind: kinds.get(path) ?? null,
                  })),
                  partial: outcome.result.partial,
                }
              : {
                  status: 'unavailable' as const,
                  message:
                    outcome.unavailable === null
                      ? 'It is no longer on this device.'
                      : 'Open it once, then its folders show here.',
                },
          () => ({ status: 'unavailable' as const, message: unreadable }),
        );
      },
    };
  }, [activeWorkspaceId, activeWorkspaceDescriptor?.name, otherWorkspaces, withWorkspaceStorage]);

  /**
   * Move a document of the open workspace, with its companion folder, into a
   * folder of another workspace. Its pin follows it, and the other
   * workspace's digest is read again so Home and Tasks show it there.
   */
  const fileInWorkspace = useCallback(
    async (path: string, choice: FolderChoice) => {
      const source = provider;
      const workspaceId = activeWorkspaceId;
      if (!source || !workspaceId) return;
      const from = parseWorkspacePath(path);
      const name = titleOfFileName(from);
      const title = `“${name.length > 60 ? `${name.slice(0, 59)}…` : name}”`;
      try {
        const outcome = await withWorkspaceStorage(choice.workspaceId, (destination) =>
          moveFileBetweenWorkspaces(source, destination, from, choice.path),
        );
        if (!('result' in outcome)) {
          showToast(
            'error',
            outcome.unavailable === null
              ? `Couldn't move ${title}. “${choice.workspaceName}” is no longer on this device.`
              : `Couldn't move ${title}. DocBlocks couldn't open “${outcome.unavailable}”: open it, then try again.`,
          );
          return;
        }
        notifyWorkspaceChanged(workspaceId, from);
        if (!getFileSystemProviderV2(source)?.capabilities.watch) {
          void explorerRef.current?.refresh();
        }
        setPinnedDocuments((current) =>
          relocatePinnedDocumentToWorkspace(
            current,
            { workspaceId, path: from },
            {
              workspaceId: choice.workspaceId,
              workspaceName: choice.workspaceName,
              path: outcome.result,
            },
          ),
        );
        refreshHomeDigest(choice.workspaceId);
        showToast('success', `Moved ${title} to ${describeChoice(choice)}.`);
      } catch (error: unknown) {
        showToast('error', `Couldn't move ${title}. ${describeActionError(error)}`);
      }
    },
    [
      provider,
      activeWorkspaceId,
      withWorkspaceStorage,
      notifyWorkspaceChanged,
      refreshHomeDigest,
      showToast,
    ],
  );

  // Documents shared to a phone before there was a drawer to file them in
  // wait in its Inbox. The open workspace's drawer offers them, once each, on
  // Home and on the drawer's own page.
  const unfiledHere = kindFoldersOf(workspaceTasks.kindFolders, 'unfiled')[0]?.path;
  const [phoneInbox, setPhoneInbox] = useState<readonly PhoneInboxItem[]>([]);
  const [phoneInboxScan, setPhoneInboxScan] = useState(0);
  const offerPhoneInbox =
    mobileHost &&
    shellPagesAvailable &&
    unfiledHere !== undefined &&
    (shellPage?.kind === 'home' || selectedKindFolder?.settings.kind === 'unfiled');
  useEffect(() => {
    if (!offerPhoneInbox) {
      setPhoneInbox([]);
      return;
    }
    let cancelled = false;
    void withWorkspaceStorage(DEVICE_WORKSPACE_ID, (device) => listPhoneInbox(device), 'silent')
      .then((outcome) => {
        if (cancelled) return;
        const declined = loadDeclinedInboxIds();
        setPhoneInbox(
          'result' in outcome ? outcome.result.filter((item) => !declined.has(item.id)) : [],
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [offerPhoneInbox, activeWorkspaceId, unfiledHere, phoneInboxScan, withWorkspaceStorage]);

  const filePhoneInbox = useCallback(async () => {
    const items = phoneInbox;
    const target = provider;
    const workspaceId = activeWorkspaceId;
    const folder = unfiledHere;
    if (items.length === 0 || !target || !workspaceId || folder === undefined) return;
    const drawerName = folder.slice(folder.lastIndexOf('/') + 1) || 'the workspace';
    try {
      const outcome = await withWorkspaceStorage(DEVICE_WORKSPACE_ID, async (device) => {
        let moved = 0;
        const stayed: string[] = [];
        for (const item of items) {
          const filed = await fileIncomingDocument({
            source: device,
            path: item.path,
            target,
            folder,
          });
          if (filed) moved += 1;
          else stayed.push(item.id);
        }
        return { moved, stayed };
      });
      if (!('result' in outcome)) {
        showToast('error', "Couldn't reach this phone's Inbox. Try again.");
        return;
      }
      const { moved, stayed } = outcome.result;
      // Offered once: what could not be moved stays in the Inbox folder, unasked.
      declineInboxIds(stayed);
      if (moved > 0) {
        notifyWorkspaceChanged(workspaceId, folder);
        if (workspaceId !== DEVICE_WORKSPACE_ID) notifyWorkspaceChanged(DEVICE_WORKSPACE_ID);
        void explorerRef.current?.refresh();
      }
      const movedText =
        moved === 1
          ? `Moved 1 document to ${drawerName}.`
          : `Moved ${moved} documents to ${drawerName}.`;
      const stayedText =
        stayed.length === 0
          ? ''
          : stayed.length === 1
            ? "1 couldn't be moved and is still in this phone's Inbox folder."
            : `${stayed.length} couldn't be moved and are still in this phone's Inbox folder.`;
      showToast(
        moved > 0 ? 'success' : 'error',
        moved > 0 ? `${movedText}${stayedText ? ` ${stayedText}` : ''}` : stayedText,
      );
    } finally {
      setPhoneInboxScan((scan) => scan + 1);
    }
  }, [
    phoneInbox,
    provider,
    activeWorkspaceId,
    unfiledHere,
    withWorkspaceStorage,
    notifyWorkspaceChanged,
    showToast,
  ]);

  const declinePhoneInbox = useCallback(() => {
    declineInboxIds(phoneInbox.map((item) => item.id));
    setPhoneInbox([]);
  }, [phoneInbox]);

  // Reminders: every workspace's open tasks, from the open one's index and the
  // others' digests, handed to the host whenever they change.
  const notificationsHost = maybeGetDocBlocksHost()?.notifications ?? null;
  const [reminderPreferences, setReminderPreferences] = useState(loadReminderPreferences);
  const { reminderItems, reminderWorkspaceNames } = useMemo(() => {
    const names = new Map<string, string>();
    if (activeWorkspaceId) names.set(activeWorkspaceId, activeWorkspaceDescriptor?.name ?? '');
    const items: TaskItem[] = [...workspaceTasks.items];
    for (const summary of otherWorkspaces) {
      names.set(summary.workspaceId, summary.name);
      if (summary.digest) items.push(...summary.digest.items);
    }
    return { reminderItems: items, reminderWorkspaceNames: names };
  }, [workspaceTasks.items, otherWorkspaces, activeWorkspaceId, activeWorkspaceDescriptor?.name]);
  // Ask is limited to the active workspace, even when reminders span several.
  const askFactsRef = useRef<() => string | null>(() => null);
  askFactsRef.current = () =>
    workspaceAiAllowed ? taskFacts(workspaceTasks.items, today, reminderWorkspaceNames) : null;
  const askFacts = useCallback(() => askFactsRef.current(), []);
  // What Ask suggests after an answer is carried out through the page actions,
  // so a suggested task lands where a typed one would.
  const openAskPath = useCallback(
    (path: string) => void handleSelect(`/${path.replace(/^\/+/, '')}`, 'file'),
    [handleSelect],
  );
  const askActions = useMemo<AskActions | undefined>(
    () =>
      pageActions
        ? {
            run: async (action) =>
              (await import('../Ai/chat-actions.js')).applyProposedAction(action, pageActions),
            open: openAskPath,
          }
        : undefined,
    [pageActions, openAskPath],
  );
  // A change the model proposed in Ask is written the same way once accepted,
  // and only into the workspace it was proposed in.
  const askChangeTarget = useMemo<ChangeTarget | undefined>(
    () =>
      pageActions && activeWorkspaceId
        ? { workspace: workspaceCatalogId(activeWorkspaceId), runner: pageActions }
        : undefined,
    [pageActions, activeWorkspaceId],
  );
  useReminderSync({
    notifications: notificationsHost,
    // Only turning reminders off cancels them. A loose file opened from the
    // OS, or no workspace yet, leaves the tasks unknown: the kept set stands.
    enabled: reminderPreferences.enabled,
    allDayTime: reminderPreferences.allDayTime,
    items: reminderItems,
    workspaceNames: reminderWorkspaceNames,
    today,
    ready:
      shellPagesAvailable &&
      workspaceIndex.status.phase === 'ready' &&
      !workspaceIndex.status.upgrading,
  });
  const changeReminderPreferences = useCallback(
    async (next: ReminderPreferences): Promise<string | null> => {
      if (next.enabled && !reminderPreferences.enabled && notificationsHost) {
        let permission;
        try {
          permission = await notificationsHost.requestPermission();
        } catch {
          permission = 'unavailable' as const;
        }
        if (permission === 'denied') {
          return 'Notifications are turned off for DocBlocks. Turn them on in your system settings, then try again.';
        }
        if (permission === 'unavailable') return 'This device cannot show reminders.';
      }
      setReminderPreferences(next);
      saveReminderPreferences(next);
      return null;
    },
    [reminderPreferences.enabled, notificationsHost],
  );

  /**
   * Import files into the Unfiled drawer, setting it up quietly if there is
   * none: what a drop or paste on Home does, and what Quick Jot does with
   * Word, PDF or slides dropped on their own. Resolves the imported paths.
   */
  const importFilesToUnfiled = useCallback(
    async (files: readonly File[]): Promise<readonly string[]> => {
      if (!pageActions || !provider || !activeWorkspaceId) return [];
      const folder = await pageActions.ensureUnfiled();
      if (folder === null) return [];
      const result = await importDroppedFiles(files, provider, { folder });
      notifyWorkspaceChanged(activeWorkspaceId, folder);
      void explorerRef.current?.refresh();
      const summary = summariseImport(result);
      if (summary) showToast(summary.kind, summary.message);
      return result.imported.map((imported) => imported.path);
    },
    [pageActions, provider, activeWorkspaceId, notifyWorkspaceChanged, showToast],
  );

  const [lastJotTask, setLastJotTask] = useState<{ workspace: string | null; path: string } | null>(
    null,
  );
  const offersQuickJotTask = kindFoldersOf(workspaceTasks.kindFolders, 'tasks').length > 0;
  const offersQuickJotJournal = kindFoldersOf(workspaceTasks.kindFolders, 'journal').length > 0;
  const quickJotActions = useMemo(
    () =>
      pageActions
        ? createQuickJotActions({
            actions: pageActions,
            importToUnfiled: importFilesToUnfiled,
            openDocument: (path) => void handleSelect(`/${path.replace(/^\/+/, '')}`, 'file'),
            report: showToast,
            today: () => localDateOf(new Date()),
            offersTask: true,
            onTaskSaved: (path) => setLastJotTask({ workspace: activeWorkspaceId, path }),
            offersJournal: offersQuickJotJournal,
          })
        : null,
    [
      pageActions,
      importFilesToUnfiled,
      handleSelect,
      showToast,
      activeWorkspaceId,
      offersQuickJotJournal,
    ],
  );

  // Home offers each feature that is off, and could be turned on here, as a module.
  const offersAi = hostAi !== undefined && isAiOptedOut(aiStatus);
  const offersDictation =
    allowDictation &&
    speechInput !== null &&
    speech?.transcribe !== undefined &&
    speechStatus?.stt.state === 'download-required';
  const offersNarration =
    speech?.synthesize !== undefined && speechStatus?.tts.state === 'download-required';
  const offersQuickJot = !quickJotVisible && quickJotActions !== null;
  const showQuickJot = quickJotSetting.onChange;

  // Voice notes: wherever the pages work and this device can record. Saving
  // goes through the pages' actions, so a note lands exactly where a note
  // typed on the Unfiled page would.
  const [voiceNotesUsed, setVoiceNotesUsed] = useState(loadVoiceNotesUsed);
  const voiceNotesContext = useMemo<VoiceNotesContext | undefined>(() => {
    if (!pageActions || !allowRecording || !canRecordVoiceNotes()) return undefined;
    const transcription: VoiceNotesContext['transcription'] =
      speechInput && speech?.transcribe
        ? speechStatus?.stt.state === 'download-required'
          ? 'needs-setup'
          : 'ready'
        : 'elsewhere';
    return {
      transcription,
      confirm: (message: string) =>
        confirmAction({
          title: 'Discard recording',
          message,
          confirmLabel: 'Discard',
          destructive: true,
        }),
      save: async (note: FinishedVoiceNote) => {
        const path = await pageActions.saveVoiceNote({
          data: note.data,
          extension: note.extension,
          recordedAt: note.startedAt,
          heading: voiceNoteHeading(note.startedAt),
        });
        if (path !== null) {
          saveVoiceNotesUsed();
          setVoiceNotesUsed(true);
          void handleSelect(`/${path.replace(/^\/+/, '')}`, 'file');
        }
        return path;
      },
    };
  }, [
    pageActions,
    allowRecording,
    speechInput,
    speech,
    speechStatus?.stt.state,
    confirmAction,
    handleSelect,
  ]);
  const openVoiceNotes = useCallback(
    () => void showShellRouteRef.current({ kind: 'voice-note' }),
    [],
  );

  const featureOffers = useMemo<FeatureOffers>(
    () => ({
      ...(offersAi ? { ai: () => void acceptAiInvitation() } : {}),
      ...(offersDictation ? { dictation: openDictationSettings } : {}),
      ...(offersNarration ? { narration: openNarrationSettings } : {}),
      ...(offersQuickJot ? { quickJot: () => showQuickJot(true) } : {}),
      ...(voiceNotesContext && !voiceNotesUsed ? { voiceNotes: openVoiceNotes } : {}),
    }),
    [
      offersAi,
      offersDictation,
      offersNarration,
      offersQuickJot,
      acceptAiInvitation,
      openDictationSettings,
      openNarrationSettings,
      showQuickJot,
      voiceNotesContext,
      voiceNotesUsed,
      openVoiceNotes,
    ],
  );

  const startWork = {
    create: (template: NewDocumentGalleryChoice['template']) =>
      void createFromGallery({ template, format: 'markdown' }, ''),
    open: (files: File[]) => void handleImportFilesToEditor(files, { openFirst: true }),
  };
  const shellPageContext = useMemo<ShellPageContext | null>(() => {
    if (!shellPagesAvailable || !activeWorkspaceId) return null;
    const actions = pageActions;
    return {
      workspaceId: activeWorkspaceId,
      workspaceName: activeWorkspaceDescriptor?.name ?? 'Workspace',
      index: workspaceIndex.index,
      generation: workspaceIndex.status.generation,
      listing: !workspaceIndex.status.listed,
      today,
      actions: pageActions,
      singlePane,
      onShowFiles: () => setMobileShowEditor(false),
      openDocument: (path) => void handleSelect(path, 'file'),
      openFolder: (path) => void showShellRouteRef.current({ kind: 'folder', path }),
      openRoute: (route) => void showShellRouteRef.current(route),
      otherWorkspaces,
      openWorkspace: (workspaceId) => void openWorkspaceHome(workspaceId),
      readWorkspaceAgain: (workspaceId) => void readWorkspaceAgain(workspaceId),
      openInWorkspace: (workspaceId, path) => void openFromIds(workspaceId, `/${path}`, true),
      toggleInWorkspace: toggleTaskInWorkspace,
      ...(canBrowseWorkspace ? { workspaceSearch: homeSearch } : {}),
      ...(workspaceFolderSource ? { folderSource: workspaceFolderSource } : {}),
      ...(provider ? { fileInWorkspace } : {}),
      ...(phoneInbox.length > 0 && unfiledHere !== undefined
        ? {
            phoneInbox: {
              count: phoneInbox.length,
              drawerName: unfiledHere.slice(unfiledHere.lastIndexOf('/') + 1) || 'Unfiled',
              fileAll: filePhoneInbox,
              decline: declinePhoneInbox,
            },
          }
        : {}),
      reminders: notificationsHost
        ? { preferences: reminderPreferences, change: changeReminderPreferences }
        : null,
      featureOffers,
      ...(voiceNotesContext ? { voiceNotes: voiceNotesContext } : {}),
      ...(actions && provider
        ? {
            importToUnfiled: async (files: readonly File[]) => {
              await importFilesToUnfiled(files);
            },
          }
        : {}),
    };
  }, [
    shellPagesAvailable,
    activeWorkspaceId,
    activeWorkspaceDescriptor?.name,
    otherWorkspaces,
    openWorkspaceHome,
    readWorkspaceAgain,
    openFromIds,
    toggleTaskInWorkspace,
    canBrowseWorkspace,
    homeSearch,
    workspaceFolderSource,
    fileInWorkspace,
    phoneInbox,
    unfiledHere,
    filePhoneInbox,
    declinePhoneInbox,
    notificationsHost,
    reminderPreferences,
    changeReminderPreferences,
    featureOffers,
    voiceNotesContext,
    provider,
    importFilesToUnfiled,
    workspaceIndex.index,
    workspaceIndex.status.generation,
    workspaceIndex.status.listed,
    today,
    pageActions,
    singlePane,
    handleSelect,
  ]);

  /** Right-click actions that change what a folder is for. */
  const folderKindActionsRef = useRef<
    (entry: FileSystemEntry) => readonly { label: string; onSelect: () => void }[]
  >(() => []);
  folderKindActionsRef.current = (entry) => {
    if (!pageActions) return [];
    if (entry.kind === 'file') {
      if (!/\.(?:md|markdown|mdown)$/i.test(entry.name)) return [];
      return [
        {
          label: 'Add a due date or tags',
          onSelect: () => {
            try {
              setDetailsRequestedFor(parseWorkspacePath(entry.path));
            } catch {
              return;
            }
            // The details row lives in Write: from a Slideshow or any other
            // Use view, nothing appeared until the author switched views.
            setWriteViewRequested(true);
            void handleSelect(entry.path, 'file');
          },
        },
      ];
    }
    if (entry.kind !== 'directory') return [];
    let path;
    try {
      path = parseWorkspacePath(entry.path);
    } catch {
      return [];
    }
    const kindFolders = workspaceTasks.kindFolders;
    const own = kindFolders.find((folder) => folder.path === path);
    if (own) {
      return [
        {
          label: 'Make an ordinary folder',
          onSelect: () => void pageActions.clearKind(entry.path),
        },
      ];
    }
    // A folder inside a tasks folder is one of its lists, not a place for a new kind.
    if (kindFolderFor(kindFolders, path)?.settings.kind === 'tasks') return [];
    const make = (kind: FolderKind, label: string) => ({
      label,
      onSelect: () => void pageActions.makeKind(entry.path, kind),
    });
    return [
      make('tasks', 'Make this a tasks folder'),
      make('journal', 'Make this a journal'),
      ...(kindFoldersOf(kindFolders, 'unfiled').length === 0
        ? [make('unfiled', 'Make this the Unfiled drawer')]
        : []),
    ];
  };

  /** A document whose details row was asked for although it carries no details yet. */
  const [detailsRequestedFor, setDetailsRequestedFor] = useState<string | null>(null);
  /** Write was asked for (see `ShowWriteView`) and the editor has not shown it yet. */
  const [writeViewRequested, setWriteViewRequested] = useState(false);
  const clearWriteViewRequest = useCallback(() => setWriteViewRequested(false), []);
  const openSourcePath = selectedSourceFile ?? selectedFile;

  // A transcription can finish after its note was left. Its writes look up
  // the gateway when they run, so the note is changed through the session
  // only while it is the open document, and through storage otherwise.
  const taskGatewayRef = useRef(taskGateway);
  taskGatewayRef.current = taskGateway;
  const voiceWorkspaceRef = useRef(activeWorkspaceId);
  voiceWorkspaceRef.current = activeWorkspaceId;
  const voiceNoteFiles = useMemo<VoiceNoteFiles | null>(() => {
    if (!provider || !activeWorkspaceId) return null;
    const storage = getFileSystemProviderV2(provider);
    if (!storage) return null;
    const workspaceId = activeWorkspaceId;
    const storageGateway = createProviderTaskGateway(provider);
    const gateway = () =>
      voiceWorkspaceRef.current === workspaceId && taskGatewayRef.current
        ? taskGatewayRef.current
        : storageGateway;
    return {
      async read(path) {
        const source = await gateway().read(path);
        if (source === null) throw new Error('The note is no longer there.');
        return source;
      },
      rewrite: (path, change) => gateway().rewrite(path, async (source) => change(source)),
      async readFile(path) {
        const read = await storage.readFile(parseWorkspacePath(path));
        return read ? new Uint8Array(read.data) : null;
      },
      async writeFile(path, data) {
        const target = parseWorkspacePath(path);
        await storage.writeFile(target, data, { mode: 'upsert', createParents: true });
        notifyWorkspaceChanged(workspaceId, target);
      },
    };
  }, [provider, activeWorkspaceId, notifyWorkspaceChanged]);
  const voiceNoteSpeech = useMemo(
    () =>
      speechInput
        ? {
            provider: speechInput,
            readiness: speechStatus?.stt ?? null,
            openSettings: openDictationSettings,
          }
        : undefined,
    [speechInput, speechStatus?.stt, openDictationSettings],
  );

  const documentHeader = useMemo(() => {
    if (!pageActions || !openSourcePath || !/\.(?:md|markdown|mdown)$/i.test(openSourcePath)) {
      return null;
    }
    let path: ReturnType<typeof parseWorkspacePath>;
    try {
      path = parseWorkspacePath(openSourcePath);
    } catch {
      return null;
    }
    const location = locateTask(workspaceTasks.kindFolders, path);
    const directories = workspaceIndex.index?.getDirectories() ?? [];
    const task = location
      ? {
          bucket: location.placement.bucket,
          done: location.placement.done,
          buckets: orderBuckets(
            location.folder,
            directories
              .filter((candidate) => candidate.startsWith(`${location.folder.path}/`))
              .map((candidate) => candidate.slice(location.folder.path.length + 1))
              .filter((relative) => relative !== '' && !relative.includes('/')),
          ).map((bucket) => ({ name: bucket.name, done: bucket.done })),
        }
      : null;
    const categories = [
      ...new Set(
        workspaceTasks.documents
          .map((document) => document.category)
          .filter((category): category is string => Boolean(category)),
      ),
    ].sort((left, right) => left.localeCompare(right));
    const itemFor = (): TaskItem =>
      workspaceTasks.items.find((item) => item.path === path) ?? {
        workspaceId: activeWorkspaceId ?? '',
        path,
        title: path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''),
        done: location?.placement.done ?? false,
        folder: location?.folder.path ?? null,
        bucket: location?.placement.bucket ?? null,
        group: location?.placement.group ?? '',
        pending: false,
        lastModified: '',
      };
    const voiceStrip =
      voiceNoteFiles && activeWorkspaceId ? (
        <Suspense fallback={null}>
          <VoiceNoteStrip
            key={`voice:${path}`}
            workspaceId={activeWorkspaceId}
            path={path}
            files={voiceNoteFiles}
            {...(voiceNoteSpeech ? { speech: voiceNoteSpeech } : {})}
            {...(ai ? { ai } : {})}
            readOnly={
              selectedManagedOutput !== undefined ||
              (selectedOutsideIn !== null && !selectedOutsideInEditingEnabled)
            }
          />
        </Suspense>
      ) : null;
    return (
      <Suspense fallback={null}>
        {voiceStrip}
        <DocumentPropertiesStrip
          key={path}
          task={task}
          categories={categories}
          forceOpen={detailsRequestedFor === path}
          today={today}
          onSetDone={(done) =>
            done ? pageActions.complete(itemFor()) : pageActions.reopen(itemFor())
          }
          onMoveToBucket={(bucket) => pageActions.moveToBucket(itemFor(), bucket)}
          onClose={() => setDetailsRequestedFor(null)}
        />
      </Suspense>
    );
    // `generation` re-reads the index's folders when it publishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pageActions,
    openSourcePath,
    workspaceTasks,
    workspaceIndex.index,
    workspaceIndex.status.generation,
    detailsRequestedFor,
    today,
    activeWorkspaceId,
    voiceNoteFiles,
    voiceNoteSpeech,
    ai,
    selectedManagedOutput,
    selectedOutsideIn,
    selectedOutsideInEditingEnabled,
  ]);

  // The pages read the workspace index; make sure it is running while one shows.
  const ensureIndexForPages = workspaceIndex.ensure;
  useEffect(() => {
    if (shellPage || selectedKindFolder || shellPagesAvailable) ensureIndexForPages();
  }, [shellPage, selectedKindFolder, shellPagesAvailable, ensureIndexForPages]);

  const wikiNavigationRef = useRef(handleSelect);
  wikiNavigationRef.current = handleSelect;
  const wikiIndex = workspaceIndex.index;
  const wikiIndexGeneration = workspaceIndex.status.generation;
  const wikiHasDocument = selectedFile !== null;
  const wikiFileSet = useMemo(
    () => (wikiIndex && wikiHasDocument ? wikiFileSetKey(wikiIndex.getFiles()) : ''),
    // getFiles() is one array per generation; the key outlives generations
    // that leave the file set alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wikiIndex, wikiIndexGeneration, wikiHasDocument],
  );
  const wikiLinks = useMemo<WikiLinkSupport | null>(() => {
    if (!provider || !selectedFile || !activeWorkspaceId) return null;
    // Article names belong beside the public document, never inside its sidecar.
    const source = selectedFile;
    const extension = wikiArticleExtension(defaultNewFileFormat);
    const lookups = new Map<string, ReturnType<typeof findWikiArticle>>();
    let queue = Promise.resolve();
    const lookup = (target: string) => {
      let result = lookups.get(target);
      if (!result) {
        result = queue.then(() => findWikiArticle(provider, source, target, extension));
        queue = result.then(
          () => undefined,
          () => undefined,
        );
        lookups.set(target, result);
      }
      return result;
    };
    return {
      async suggest(query) {
        const index = workspaceIndex.index;
        if (!index) return [];
        workspaceIndex.ensure();
        await index.whenListed({ timeoutMs: 5_000 });
        return suggestWikiArticles(
          index.getFiles(),
          index.getDirectories(),
          source,
          query,
          extension,
        );
      },
      async exists(target) {
        return (await lookup(target)).exists;
      },
      async resolve(target) {
        const article = await lookup(target);
        if (!article.exists) return null;
        const href =
          selectedSourceFile !== selectedFile ? `/${article.path}` : article.relativePath;
        return href.split('/').map(encodeURIComponent).join('/');
      },
      async open(target, { create }) {
        const requestId = navigationRequestRef.current;
        const navigate = wikiNavigationRef.current;
        const { path } = await lookup(target);
        if (requestId !== navigationRequestRef.current || navigate !== wikiNavigationRef.current)
          return;
        // Creation and the destination read run inside the same session
        // transition, after flushing the source, and share its stale-nav guard.
        await navigate(path, 'file', create);
      },
    };
    // Files coming or going invalidate cached existence without walking the
    // workspace; a save that only changes contents keeps every link as it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    provider,
    selectedFile,
    selectedSourceFile,
    activeWorkspaceId,
    defaultNewFileFormat,
    workspaceIndex.index,
    workspaceIndex.ensure,
    wikiFileSet,
  ]);

  const handleEnableOutsideInEditing = useCallback(
    async (path: string) => {
      if (!provider || !activeWorkspaceId) {
        throw new Error('Open the workspace before enabling Markdown editing.');
      }
      if (
        /\.(docx|pptx)$/i.test(path) &&
        !(await confirmAction({
          title: 'Edit a converted document?',
          message:
            'Word and PowerPoint layouts, lists and spacing may change when you save. DocBlocks will keep a backup of the original file.',
          confirmLabel: 'Enable editing',
        }))
      )
        return;
      const requestId = ++navigationRequestRef.current;
      const editableRef: { current: EditableOutsideInDocument | null } = { current: null };
      const transitioned = await documentSession.transitionWithLoad(async () => {
        if (requestId !== navigationRequestRef.current) return null;
        const opened = await loadEditableShellDocument(provider, path, outsideInRenderRef.current);
        if (!opened?.outsideIn) {
          throw new Error('This file does not support outside-in Markdown editing.');
        }
        const editable = await enableOutsideInMarkdownEditing(provider, opened);
        editableRef.current = editable;
        return {
          target: createDocumentTarget(
            provider,
            activeWorkspaceId,
            editable.sourcePath,
            editable.outsideIn,
          ),
          content: editable.content,
        };
      });
      const editable = editableRef.current;
      if (!transitioned || !editable || requestId !== navigationRequestRef.current) return;
      notifyWorkspaceChanged(activeWorkspaceId, path);
      adoptSelectedDocument(editable);
      setSelectedFolder(null);
      setFolderEntries([]);
      setInitialView('wysiwyg');
      setInitialSharedMode(null);
      closeWelcomeGateway();
      pushHash(activeWorkspaceId, path);
      saveLastState({ workspaceId: activeWorkspaceId, filePath: path, view: 'wysiwyg' });
      if (singlePane) setMobileShowEditor(true);
      showToast(
        'success',
        `Markdown editing enabled. The original is backed up at ${editable.outsideIn.backupPath}.`,
      );
    },
    [
      activeWorkspaceId,
      adoptSelectedDocument,
      closeWelcomeGateway,
      confirmAction,
      createDocumentTarget,
      documentSession,
      notifyWorkspaceChanged,
      singlePane,
      provider,
      pushHash,
      showToast,
    ],
  );

  const catalogHtmlPath = useMemo(() => {
    try {
      return resolveCatalogOutputs(workspaceSettings.settings)?.html?.path ?? null;
    } catch {
      return null;
    }
  }, [workspaceSettings.settings]);
  const outsideInActionsForEntry = useCallback(
    (entry: FileSystemEntry) => {
      if (entry.kind !== 'file' || resolveOutsideInLayout(entry.path) === null) return [];
      if (catalogHtmlPath !== null && sameProviderPath(entry.path, catalogHtmlPath)) return [];
      if (
        selectedOutsideInEditingEnabled &&
        selectedFile !== null &&
        sameProviderPath(selectedFile, entry.path)
      ) {
        return [];
      }
      return [
        {
          label: 'Allow editing via markdown',
          onSelect: () => handleEnableOutsideInEditing(entry.path),
        },
      ];
    },
    [catalogHtmlPath, handleEnableOutsideInEditing, selectedFile, selectedOutsideInEditingEnabled],
  );

  const [trackingPath, setTrackingPath] = useState<string | null>(null);
  const actionsForEntry = useCallback(
    (entry: FileSystemEntry) => {
      // No capability gate here: createNativeFileActions inspects the bridge
      // and emits only the actions this host can actually perform.
      const nativeActions = createNativeFileActions(
        entry,
        nativeWorkspaceId,
        maybeGetDocBlocksHost(),
      );
      return [
        ...nativeActions,
        ...(pageActions &&
        selectedFile &&
        sameProviderPath(selectedFile, entry.path) &&
        isMarkdownFileName(entry.path)
          ? [{ label: 'Track as task…', onSelect: () => setTrackingPath(entry.path) }]
          : []),
        ...outsideInActionsForEntry(entry),
        ...folderKindActionsRef.current(entry),
      ];
    },
    [nativeWorkspaceId, outsideInActionsForEntry, pageActions, selectedFile],
  );

  const quickOpenPins = useMemo<QuickOpenPin[]>(
    () =>
      pinnedDocumentItems.map(({ workspaceId, workspaceName, path }) => ({
        workspaceId,
        workspaceName,
        path,
      })),
    [pinnedDocumentItems],
  );
  const quickOpenRecent = useMemo(
    () => (quickOpenOpen && activeWorkspaceId ? loadRecentDocuments(activeWorkspaceId) : []),
    [quickOpenOpen, activeWorkspaceId],
  );
  const handleQuickOpenChoice = useCallback(
    (item: QuickOpenItem) => {
      setQuickOpenOpen(false);
      if (item.workspaceId === activeWorkspaceId) {
        void handleSelect(item.path, 'file');
        return;
      }
      const pin = pinnedDocumentItems.find(
        (document) => document.workspaceId === item.workspaceId && document.path === item.path,
      );
      if (pin) void handlePinnedDocumentSelect(pin);
    },
    [activeWorkspaceId, handleSelect, handlePinnedDocumentSelect, pinnedDocumentItems],
  );
  const handleSearchOpen = useCallback(
    (open: WorkspaceSearchOpenRequest) => {
      // On a phone, Squisq's find toolbar replaces the one holding "Show file
      // list", which would strand the person away from their results. There
      // the document opens as before, without Find.
      const request = singlePane ? null : findRequestForSearchOpen(open);
      setSearchFind(request === null ? null : { path: open.path, request });
      // Another document opens Find once it is selected (the effect above);
      // the open one stays put in handleSelect, so its Find opens here.
      const findInOpenFile = () => {
        const openFile = selectedFileRef.current;
        if (request !== null && openFile !== null && sameProviderPath(openFile, open.path)) {
          setFindMode(true);
        }
      };
      if (open.workspaceId === undefined || open.workspaceId === activeWorkspaceId) {
        findInOpenFile();
        void handleSelect(open.path, 'file');
        return;
      }
      // A match in another workspace: that workspace opens on the document,
      // and the results stay beside it (now listing the one left as another).
      const workspaceId = open.workspaceId;
      void openFromIds(workspaceId, `/${open.path}`, true).then((opened) => {
        if (!opened) {
          const name = otherWorkspaceIndexesRef.current.find(
            (other) => other.workspaceId === workspaceId,
          )?.name;
          showToast(
            'error',
            name
              ? `DocBlocks could not open “${name}”.`
              : 'DocBlocks could not open that workspace.',
          );
          return;
        }
        // The same path in both workspaces leaves `selectedFile` unchanged.
        findInOpenFile();
        if (singlePane) setMobileShowEditor(true);
      });
    },
    [handleSelect, singlePane, activeWorkspaceId, openFromIds, showToast],
  );

  // Ask: the conversation is the shell's, so it outlives the panel when the
  // editor remounts for a cited note, and a workspace switch too: the chat
  // keeps going and stays saved in the workspace it started in.
  const askSessionRef = useRef<WorkspaceAskSession | null>(null);
  useEffect(() => () => askSessionRef.current?.clear(), []);
  // Phones index on demand; asking is a demand.
  useEffect(() => {
    if (aiPanel === 'ask') ensureWorkspaceIndex();
  }, [aiPanel, ensureWorkspaceIndex]);
  const askFindPassages = useCallback(
    (question: string) =>
      // Only where the person lets AI answers use this workspace, as for every
      // other AI action: the panel's notice says so and offers the switch.
      activeWorkspaceId &&
      workspaceGrounding &&
      workspaceIndexRef.current?.workspaceId === activeWorkspaceId
        ? findWorkspacePassages(workspaceIndexRef.current, activeWorkspaceId, question, {
            exclude: chatPathsRef.current(),
            // A person waiting on an answer can wait for a cold model too.
            deadlineMs: 4_000,
          })
        : Promise.resolve([]),
    [activeWorkspaceId, workspaceGrounding],
  );
  // Where the host and the chosen model can run a turn with tools, the model
  // reads the workspace for itself and proposes changes (`Ai/ask-turn.ts`).
  const askRunTurn = hostAi?.runTurn;
  const askToolTurns =
    askRunTurn !== undefined &&
    aiStatus?.kind === 'ready' &&
    aiStatus.model?.toolTurns?.supported === true;
  // Read when a message is sent, so a turn sees the workspace as it is then.
  const askWorkspaceRef = useRef<() => AskWorkspace | null>(() => null);
  askWorkspaceRef.current = () => {
    const index = workspaceIndexRef.current;
    if (!workspaceAiAllowed || !activeWorkspaceId || !taskGateway || !index) return null;
    // Between workspaces the index can still be the last one's.
    if (index.workspaceId !== activeWorkspaceId) return null;
    return createIndexAskWorkspace({
      index,
      catalogId: workspaceCatalogId(activeWorkspaceId),
      // Through the gateway, so the open note is read as typed, saved or not.
      read: (path) => taskGateway.read(path).catch(() => null),
      excluded: chatPathsRef.current,
      tasks: askFacts,
      semantic: workspaceGrounding,
    });
  };
  const askContextRef = useRef<() => AskTurnFacts>(() => ({ today }));
  askContextRef.current = () => {
    const open = (selectedSourceFile ?? selectedFile)?.replace(/^\/+/u, '') ?? null;
    // Only a note the model could read: an open image or data file is not one.
    return { today, openNote: open && /\.(?:md|markdown|mdown)$/iu.test(open) ? open : null };
  };
  const askTools = useMemo<AskTools | undefined>(
    () =>
      askRunTurn && askToolTurns
        ? {
            ai: { runTurn: askRunTurn },
            workspace: () => askWorkspaceRef.current(),
            context: () => askContextRef.current(),
          }
        : undefined,
    [askRunTurn, askToolTurns],
  );
  const handleOpenCitedNote = useCallback(
    (reference: WorkspacePassageReference, passage: string) => {
      if (!activeWorkspaceId || reference.catalogId !== workspaceCatalogId(activeWorkspaceId)) {
        const elsewhere = otherWorkspaces.find(
          (summary) => workspaceCatalogId(summary.workspaceId) === reference.catalogId,
        );
        showToast(
          'error',
          elsewhere
            ? `That note is in “${elsewhere.name}”. Open that workspace to see it.`
            : 'That note is in another workspace.',
        );
        return;
      }
      // A compact window shows the panel over the editor; the note needs the room.
      // The conversation is kept and returns when the panel is opened again.
      if (formFactor.widthClass === 'compact') setAiPanel(null);
      handleSearchOpen({
        path: reference.path,
        match: null,
        query: findTextForPassage(passage),
        matchCase: false,
        wholeWord: false,
      });
    },
    [activeWorkspaceId, formFactor.widthClass, handleSearchOpen, showToast, otherWorkspaces],
  );
  const handleSaveAnswerNote = useCallback(
    async (title: string, markdownFor: (path: string) => string) => {
      if (!provider) throw new Error('Open a workspace to save the answer as a note.');
      // Into the Unfiled drawer when the workspace has one, to be filed later.
      const unfiled = kindFoldersOf(kindFoldersRef.current, 'unfiled')[0]?.path;
      const folder = unfiled ? `${unfiled}/` : '';
      let path = `${folder}${title}.md`;
      for (let n = 2; await providerEntryExists(provider, path); n += 1) {
        path = `${folder}${title} ${n}.md`;
      }
      await createMarkdownFile(provider, path, markdownFor(path));
      notifyWorkspaceChanged(activeWorkspaceId ?? provider.id, path);
      setExplorerKey((key) => key + 1);
      await handleSelect(path, 'file');
    },
    [provider, activeWorkspaceId, notifyWorkspaceChanged, handleSelect],
  );
  // Saved chats: one Markdown file per conversation in the workspace's chats
  // folder, each answer appended as it settles (`Ai/ask-chats.ts`).
  const askChatItems = useMemo(
    () =>
      shellPagesAvailable && workspaceIndex.index
        ? listChats(workspaceIndex.index.getDocuments(), workspaceTasks.kindFolders)
        : [],
    // `generation` is the index's change signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      shellPagesAvailable,
      workspaceIndex.index,
      workspaceIndex.status.generation,
      workspaceTasks.kindFolders,
    ],
  );
  /** Where the open workspace's chats are written: through the editor when one is open. */
  const askChatStoreRef = useRef<{ workspaceId: string; store: ChatStore } | null>(null);
  askChatStoreRef.current = (() => {
    const storage = provider ? getFileSystemProviderV2(provider) : null;
    if (!activeWorkspaceId || !taskGateway || !storage) return null;
    if (getTransientWorkspace(activeWorkspaceId) !== null) return null;
    return {
      workspaceId: activeWorkspaceId,
      store: { gateway: taskGateway, storage, kindFolders: workspaceTasks.kindFolders },
    };
  })();
  const saveAskTurn = useCallback(
    async (turn: AskTurn, chat: AskChat | null): Promise<AskChat | null> => {
      const open = askChatStoreRef.current;
      const workspaceId = chat?.workspaceId ?? activeWorkspaceId;
      if (!workspaceId) return null;
      try {
        const { saveChatTurn } = await import('../Ai/ask-chats.js');
        if (open && open.workspaceId === workspaceId) {
          const path = await saveChatTurn(open.store, chat?.path ?? null, turn);
          notifyWorkspaceChanged(workspaceId, path);
          if (!open.store.storage.capabilities.watch) void explorerRef.current?.refresh();
          return { workspaceId, path };
        }
        // Started in a workspace that is no longer open: saved there all the
        // same. This runs when an answer finishes, not from a click, so a
        // browser folder whose access lapsed is reported, never asked for.
        const outcome = await withWorkspaceStorage(
          workspaceId,
          async (other) => {
            const storage = getFileSystemProviderV2(other);
            if (!storage) return null;
            const store = { gateway: createProviderTaskGateway(other), storage, kindFolders: [] };
            return saveChatTurn(store, chat?.path ?? null, turn);
          },
          'silent',
        );
        if ('result' in outcome) {
          return outcome.result ? { workspaceId, path: outcome.result } : null;
        }
        showToast(
          'error',
          outcome.unavailable
            ? `Couldn't save this chat in “${outcome.unavailable}”. Open that workspace to keep it.`
            : "Couldn't save this chat: the workspace it started in is not on this device.",
        );
        return null;
      } catch (error: unknown) {
        showToast('error', `Couldn't save this chat. ${describeActionError(error)}`);
        return null;
      }
    },
    [activeWorkspaceId, notifyWorkspaceChanged, withWorkspaceStorage, showToast],
  );
  // An accepted change is noted in the chat's file, so the saved conversation
  // says what was done and not only what was proposed.
  const recordAskChange = useCallback(
    (change: StagedChange) => {
      const open = askChatStoreRef.current;
      const chat = askSessionRef.current?.getSnapshot().chat;
      // The change was written to the open workspace; a chat kept elsewhere is left as it is.
      if (!open || !chat || chat.workspaceId !== open.workspaceId) return;
      void (async () => {
        try {
          const { recordAcceptedChange } = await import('../Ai/ask-chats.js');
          await recordAcceptedChange(open.store, chat.path, change);
          notifyWorkspaceChanged(open.workspaceId, chat.path);
        } catch {
          // The change itself is written; the chat only misses its note of it.
        }
      })();
    },
    [notifyWorkspaceChanged],
  );
  const openAskChat = useCallback(
    async (path: string) => {
      const open = askChatStoreRef.current;
      const session = askSessionRef.current;
      if (!open || !session) return;
      const source = await open.store.gateway.read(path).catch(() => null);
      if (source === null) {
        showToast('error', 'That chat is no longer there.');
        return;
      }
      const [{ chatTurnsFromMarkdown }, { resetAskProposals }] = await Promise.all([
        import('../Ai/ask-chats.js'),
        import('../Ai/ask-proposals.js'),
      ]);
      const turns = chatTurnsFromMarkdown(source, path, open.workspaceId);
      if (!turns || turns.length === 0) {
        // Not a conversation Ask can continue: open it as the note it is.
        void handleSelect(`/${path.replace(/^\/+/u, '')}`, 'file');
        return;
      }
      resetAskProposals(session);
      session.restore(turns, { workspaceId: open.workspaceId, path });
    },
    [showToast, handleSelect],
  );
  const renameAskChat = useCallback(
    async (path: string, title: string): Promise<boolean> => {
      const gateway = askChatStoreRef.current?.store.gateway;
      if (!gateway) return false;
      const from = parseWorkspacePath(path);
      const to = workspacePathJoin(
        workspacePathDirname(from),
        markdownFileNameForTitle(title, 'Chat'),
      );
      if (to === from) return true;
      try {
        // A change of case alone is the same file on most disks.
        if (to.toLowerCase() !== from.toLowerCase() && (await gateway.exists(to))) {
          showToast('error', `There is already a chat called “${titleOfFileName(to)}”.`);
          return false;
        }
        await gateway.move(from, to);
      } catch (error: unknown) {
        showToast('error', `Couldn't rename that chat. ${describeActionError(error)}`);
        return false;
      }
      askSessionRef.current?.moveChat(from, to);
      return true;
    },
    [showToast],
  );
  const deleteAskChat = useCallback(
    (path: string) => {
      const open = askChatStoreRef.current;
      if (!pageActions || !open) return;
      void (async () => {
        await pageActions.remove(path);
        if (await open.store.gateway.exists(path).catch(() => true)) return;
        // Deleting the chat showing starts a new one.
        const session = askSessionRef.current;
        if (session?.getSnapshot().chat?.path === path) session.clear();
      })();
    },
    [pageActions],
  );
  const askChats = useMemo<AskChats | undefined>(
    () =>
      pageActions && activeWorkspaceId && askChatStoreRef.current
        ? {
            items: askChatItems,
            workspaceId: activeWorkspaceId,
            onOpen: (path) => void openAskChat(path),
            onRename: renameAskChat,
            onDelete: deleteAskChat,
          }
        : undefined,
    [pageActions, activeWorkspaceId, askChatItems, openAskChat, renameAskChat, deleteAskChat],
  );
  chatPathsRef.current = () =>
    workspaceIndexRef.current
      ? chatDocumentPaths(workspaceIndexRef.current.getDocuments(), kindFoldersRef.current)
      : new Set();

  // Bind each request to the workspace and model selected when the user submitted it.
  const askModel = hostSemanticSearch.status;
  const askIdentity = JSON.stringify([
    activeWorkspaceId,
    workspaceAiAllowed,
    workspaceGrounding,
    aiStatus?.kind === 'ready'
      ? [aiStatus.provider.mode, aiStatus.provider.name, aiStatus.model?.id, aiStatus.model?.local]
      : null,
  ]);
  const liveAskIdentity = useRef(askIdentity);
  liveAskIdentity.current = askIdentity;
  const notePath = askContextRef.current().openNote;
  const askAccess: AskAccess = {
    status: aiStatus,
    workspaceId: activeWorkspaceId,
    workspaceName: activeWorkspaceDescriptor?.name ?? 'Workspace',
    allowed: workspaceAiAllowed,
    note:
      notePath &&
      activeWorkspaceId &&
      editorGenerationSettled &&
      !selectedOutsideIn &&
      !selectedImage
        ? {
            path: notePath,
            snapshot: () => {
              const snapshot = documentSession.getSnapshot();
              if (
                snapshot.generation !== editorGeneration ||
                askContextRef.current().openNote !== notePath
              )
                return null;
              return {
                path: notePath,
                catalogId: workspaceCatalogId(activeWorkspaceId),
                text: snapshot.content,
              };
            },
          }
        : null,
    chatFolder: askChatStoreRef.current
      ? (kindFoldersOf(workspaceTasks.kindFolders, 'chats')[0]?.path ?? 'Chats')
      : null,
    openSettings: openAiSettings,
    newDocument: handleNewFile,
    current: () => liveAskIdentity.current === askIdentity,
  };
  // With tools the model searches by words where meaning is not ready, so the
  // only thing that can keep it out of the workspace is the person's switch.
  const askNotice: AskNotice | null =
    activeWorkspaceId && !workspaceAiAllowed
      ? {
          kind: 'grounding-off',
          remote: aiProviderRemote,
          reads: !!askTools,
          onAllow: () => handleWorkspaceGroundingChange(true),
        }
      : askTools
        ? !workspaceIndex.index || workspaceIndex.index.workspaceId !== activeWorkspaceId
          ? {
              kind: 'not-ready',
              message:
                'Preparing workspace search. Chat only and an open note work without search.',
            }
          : null
        : !semanticSearchAvailable
          ? {
              kind: 'not-ready',
              message: 'Workspace search is unavailable. Choose Chat only or open a note.',
            }
          : !semanticSearchEnabled
            ? { kind: 'semantic-off', onAllow: () => handleSemanticSearchChange(true) }
            : askModel && askModel.state !== 'ready'
              ? {
                  kind: 'not-ready',
                  message:
                    askModel.state === 'downloading'
                      ? 'The search model is downloading. You can still use Chat only or an open note.'
                      : askModel.state === 'download-required'
                        ? 'Answers come from notes found by meaning, which needs the search model on this device.'
                        : 'Search by meaning is unavailable. You can still use Chat only or an open note.',
                  onOpenSettings: openSearchSettings,
                }
              : !workspaceGrounding
                ? {
                    kind: 'grounding-off',
                    remote: aiProviderRemote,
                    onAllow: () => handleWorkspaceGroundingChange(true),
                  }
                : null;
  const askProgress = workspaceIndex.semantic;
  // How far meaning search has got matters only where it is all Ask has.
  const askCoverage =
    !askTools && askProgress && askProgress.total > 0 && askProgress.embedded < askProgress.total
      ? `Answers can draw on ${Math.floor((askProgress.embedded / askProgress.total) * 100)}% of this workspace so far; the rest is still being prepared.`
      : null;

  const handleEditorLinkClick = useCallback(
    (href: string): boolean => {
      const target = resolveShellEditorLinkTarget(href, selectedSourceFile ?? selectedFile);
      if (!target) {
        showToast(
          'error',
          'DocBlocks only opens HTTP(S) links or Markdown and HTML files inside this workspace.',
        );
        return true;
      }
      if (target.kind === 'fragment') return false;

      if (target.kind === 'external') {
        void openExternalUrl(target.url).catch((error: unknown) => {
          showToast(
            'error',
            error instanceof Error ? error.message : 'Could not open the external link.',
          );
        });
        return true;
      }

      void (async () => {
        if (!provider) return;
        try {
          if (!(await providerEntryExists(provider, target.path))) {
            showToast('error', 'The linked document was not found in this workspace.');
            return;
          }
          await handleSelect(target.path, 'file');
        } catch (error: unknown) {
          showToast(
            'error',
            error instanceof Error ? error.message : 'Could not open the linked document.',
          );
        }
      })();
      return true;
    },
    [handleSelect, provider, selectedFile, selectedSourceFile, showToast],
  );

  const handleTreeMutation = useCallback<FileTreeMutationHandler>(
    async (change, mutate) => {
      if (!provider) {
        await mutate();
        return;
      }

      if (change.type === 'delete' && recoverable) {
        const move = () => moveToRecovery(provider, change.path, change.kind);
        if (selectedFile && pathContains(change.path, selectedFile)) {
          const target = documentSession.getSnapshot().targetKey;
          await documentSession.flush('transition');
          await documentSession.delete(async () => {
            const state = documentSession.getSnapshot();
            if (
              state.targetKey !== target ||
              state.persistedRevision !== state.revision ||
              state.conflict
            ) {
              throw new Error('The document changed. Please try again.');
            }
            await move();
          });
        } else await move();
        setExplorerKey((key) => key + 1);
        showToast('success', 'Moved to Recently deleted.');
        return;
      }
      let mutateDocument = mutate;
      if (change.kind === 'file') {
        const oldLayout = resolveOutsideInLayout(
          change.type === 'move' ? change.oldPath : change.path,
        );
        if (oldLayout && change.type === 'move') {
          const nextLayout = resolveOutsideInLayout(change.newPath);
          if (!nextLayout || nextLayout.format !== oldLayout.format) {
            throw new Error(
              `Keep the .${oldLayout.format} extension when renaming this outside-in document.`,
            );
          }
        }
        if (oldLayout && change.type === 'delete') {
          mutateDocument = async () => {
            await mutate();
            try {
              await removeOutsideInCompanion(provider, oldLayout);
            } catch (error: unknown) {
              showToast(
                'error',
                error instanceof Error
                  ? `The rendered file was deleted, but its companion could not be removed: ${error.message}`
                  : 'The rendered file was deleted, but its companion could not be removed.',
              );
            }
          };
        }
      }

      if (!activeWorkspaceId || !selectedFile) {
        await mutateDocument();
        return;
      }

      if (change.type === 'move') {
        const nextFile = relocateProviderPath(selectedFile, change.oldPath, change.newPath);
        if (nextFile !== selectedFile) {
          let nextSource = relocateProviderPath(
            selectedSourceFile ?? selectedFile,
            change.oldPath,
            change.newPath,
          );
          let nextOutsideIn: OutsideInLayout | null = null;
          if (selectedOutsideIn) {
            nextOutsideIn = relocateOutsideInLayout(selectedOutsideIn, nextFile);
            nextSource = nextOutsideIn.markdownPath;
          }
          const snapshot = await documentSession.retarget(
            createDocumentTarget(provider, activeWorkspaceId, nextSource, nextOutsideIn),
            () => mutateDocument({ rewriteMarkdown: false }),
          );
          // A document that is still only its `# Title` is called what its
          // file is called (see linked-title.ts): once it reopens under the
          // new name, its title takes that name, unless the name came from
          // the title. In the editor, not here: rewriting the session while
          // it moves raced the reopening editor and lost keys typed meanwhile.
          const newTitle = titleFieldName(basenameOf(change.newPath));
          if (
            change.kind === 'file' &&
            !renamingFromTitleRef.current &&
            isMarkdownFileName(nextSource) &&
            (!selectedOutsideIn || selectedOutsideInEditingEnabled) &&
            newTitle !== titleFieldName(basenameOf(change.oldPath))
          ) {
            setPendingRetitle({ path: nextFile, title: newTitle });
          }
          if (nextOutsideIn || change.kind === 'file') {
            const linkedContent = nextOutsideIn
              ? await withOutsideInMetadata(snapshot.content, nextOutsideIn)
              : await rewriteCompanionReferences(snapshot.content, change.oldPath, change.newPath);
            if (linkedContent !== snapshot.content && snapshot.targetKey) {
              documentSession.edit(linkedContent, {
                targetKey: snapshot.targetKey,
                generation: snapshot.generation,
              });
              await documentSession.flush('transition');
            }
          }
          return;
        }
      }

      if (change.type === 'delete' && pathContains(change.path, selectedFile)) {
        await documentSession.delete(mutateDocument);
        return;
      }

      await mutateDocument();
    },
    [
      provider,
      activeWorkspaceId,
      selectedFile,
      selectedSourceFile,
      selectedOutsideIn,
      selectedOutsideInEditingEnabled,
      recoverable,
      documentSession,
      createDocumentTarget,
      showToast,
    ],
  );

  const handleTreeChange = useCallback(
    async (change?: FileTreeChange) => {
      if (!provider) return;
      notifyWorkspaceChanged(activeWorkspaceId);
      if (change?.type === 'move' && change.oldPath && change.newPath) {
        if (activeWorkspaceId) {
          setPinnedDocuments((current) =>
            relocatePinnedDocuments(current, activeWorkspaceId, change.oldPath, change.newPath),
          );
          relocateRecentDocuments(activeWorkspaceId, change.oldPath, change.newPath);
        }
        const nextFile = selectedFile
          ? relocateProviderPath(selectedFile, change.oldPath, change.newPath)
          : null;
        const nextFolder = selectedFolder
          ? relocateProviderPath(selectedFolder, change.oldPath, change.newPath)
          : null;

        if (nextFile !== selectedFile) {
          if (nextFile) {
            const opened = await loadEditableShellDocument(
              provider,
              nextFile,
              outsideInRenderRef.current,
            );
            adoptSelectedDocument(opened);
          } else {
            adoptRegularDocument(nextFile);
          }
          if (activeWorkspaceId) {
            pushHash(activeWorkspaceId, nextFile);
            if (nextFile) {
              saveLastState({
                workspaceId: activeWorkspaceId,
                filePath: nextFile,
                view: 'wysiwyg',
              });
            }
          }
        }
        if (nextFolder !== selectedFolder) setSelectedFolder(nextFolder);
        if (nextFolder) setFolderEntries(await readProviderDirectory(provider, nextFolder));
        return;
      }

      if (change?.type === 'delete' && activeWorkspaceId) {
        for (const document of pinnedDocuments) {
          if (
            document.workspaceId === activeWorkspaceId &&
            pathContains(change.path, document.path)
          ) {
            setPinnedAvailability(document, 'missing');
          }
        }
      }

      // If the open file was deleted, clear the editor
      if (selectedFile) {
        const exists = await providerEntryExists(provider, selectedFile);
        if (!exists) {
          adoptSelectedDocument(null);
          if (activeWorkspaceId) pushHash(activeWorkspaceId, null);
        }
      }
      if (selectedFolder) {
        const entries = await readProviderDirectory(provider, selectedFolder);
        setFolderEntries(entries);
      }
    },
    [
      provider,
      adoptRegularDocument,
      adoptSelectedDocument,
      selectedFile,
      selectedFolder,
      activeWorkspaceId,
      notifyWorkspaceChanged,
      pinnedDocuments,
      pushHash,
      setPinnedAvailability,
    ],
  );

  const acquirePinnedDocumentProvider = useCallback(
    async (
      document: PinnedDocument,
      folderAccess: FolderAccess = 'prompt',
    ): Promise<PinnedDocumentProviderAccess> => {
      const workspace = await getWorkspace(document.workspaceId);
      if (!workspace) return { kind: 'missing-workspace' };
      if (activeWorkspaceId === workspace.id && provider) {
        return { kind: 'ready', workspace, provider, owned: false };
      }

      const transient = getTransientWorkspace(workspace.id);
      if (transient) {
        return { kind: 'ready', workspace, provider: transient.provider, owned: false };
      }

      let pinnedProvider: FileSystemProvider | null = null;
      if (workspace.type === 'host-native') {
        pinnedProvider = hostSupports('nativeWorkspaces')
          ? await createHostProviderFromWorkspace(workspace)
          : null;
      } else if (workspace.type === 'native') {
        pinnedProvider = await (
          await loadNativeFileSystem()
        ).restoreNativeFolder(
          workspace.id,
          folderAccess === 'silent' ? { prompt: false, mode: 'readwrite' } : {},
        );
      } else {
        pinnedProvider = await createIndexedDbFileSystemProvider(workspace.id, workspace.name);
      }
      if (!pinnedProvider) return { kind: 'unavailable', workspace };
      return { kind: 'ready', workspace, provider: pinnedProvider, owned: true };
    },
    [activeWorkspaceId, provider],
  );
  acquireWorkspaceProviderRef.current = acquirePinnedDocumentProvider;

  const markRelocatedPinnedDocument = useCallback((document: PinnedDocument, newPath: string) => {
    const relocated: PinnedDocument = {
      workspaceId: document.workspaceId,
      workspaceName: document.workspaceName,
      path: newPath,
    };
    setPinnedDocuments((current) =>
      relocatePinnedDocuments(current, document.workspaceId, document.path, newPath),
    );
    relocateRecentDocuments(document.workspaceId, document.path, newPath);
    setPinnedDocumentAvailability((current) => {
      const oldKey = pinnedDocumentKey(document);
      const nextKey = pinnedDocumentKey(relocated);
      const next = new Map(current);
      next.delete(oldKey);
      next.set(nextKey, 'available');
      return next;
    });
  }, []);

  /**
   * The toolbar title field's rename. It runs the explorer's own rename, so
   * the document's companion folder moves with it, the open session follows,
   * and the tree keeps its expanded folders — the same as renaming the row.
   * Resolves to the document's new path, or null when it kept its name.
   */
  const renameOpenDocument = useCallback(
    async (newName: string): Promise<string | null> => {
      const oldPath = selectedFile;
      const explorer = explorerRef.current;
      if (!oldPath || !explorer) return null;
      if (/[\\/]/.test(newName)) {
        showToast('error', 'Use a document name without slashes.');
        return null;
      }
      // Swap the name in place, keeping the path's own form as the tree does.
      const newPath = `${oldPath.slice(0, oldPath.lastIndexOf('/') + 1)}${newName}`;
      try {
        parseWorkspacePath(newPath);
      } catch {
        showToast('error', 'Use a valid document name.');
        return null;
      }
      if (sameProviderPath(newPath, oldPath)) return null;
      try {
        await explorer.renameEntry(oldPath, newPath, 'file');
      } catch (error: unknown) {
        showToast(
          'error',
          error instanceof Error ? error.message : 'The document could not be renamed.',
        );
        return null;
      }
      // A just-created document has its name now. Renaming reopens it, so
      // its heading follows the name and the caret goes in once it has.
      if (namingDocument && sameProviderPath(namingDocument.path, oldPath)) {
        setNamingDocument(null);
        setNewDocumentCaret({
          path: newPath,
          at: namingDocument.template ? 'sample' : 'end',
          retitle: { from: namingDocument.heading, to: newName.replace(/\.[^.]+$/, '') },
        });
      }
      return newPath;
    },
    [namingDocument, selectedFile, showToast],
  );
  const handleRenameOpenDocument = useCallback(
    async (newName: string): Promise<void> => {
      const from = selectedFile && titleFieldName(basenameOf(selectedFile));
      const source = documentSession.getSnapshot().content;
      const path = await renameOpenDocument(newName);
      if (
        !path ||
        !from ||
        namingDocument ||
        !isMarkdownFileName(path) ||
        !source.startsWith('# ' + from + '\n') ||
        !source.slice(from.length + 3).trim()
      )
        return;
      const to = titleFieldName(newName);
      if (
        await confirmAction({
          title: 'Update the heading too?',
          message:
            'The file was renamed. Change the first heading from “' + from + '” to “' + to + '”?',
          confirmLabel: 'Update heading',
          cancelLabel: 'Keep heading',
        })
      )
        setNewDocumentCaret({ path, at: 'end', retitle: { from, to } });
    },
    [renameOpenDocument, selectedFile, namingDocument, documentSession, confirmAction],
  );

  /**
   * The person retitled the open document in Write view while it is still
   * only its `# Title`: the file takes that name, numbered past any other
   * document already called that, and the title stays as typed. Renaming
   * reopens the document, so keys are held from here and the caret goes back
   * beneath the title once it has reopened.
   */
  const handleLinkedTitle = useCallback(
    (title: string) => {
      const oldPath = selectedFile;
      if (!provider || !oldPath || selectedManagedOutput !== undefined) return;
      const name = fileStemForTitle(title);
      // A change of case alone is not worth a rename some file systems refuse.
      if (!name || name.toLowerCase() === titleFieldName(basenameOf(oldPath)).toLowerCase()) {
        return;
      }
      const requestId = navigationRequestRef.current;
      cancelTypedWhileOpening();
      typedWhileOpeningRef.current = startTypedWhileOpening();
      // A task later: Squisq hands the shell this keystroke's Markdown in an
      // effect after it renders, and the rename saves what the session holds.
      window.setTimeout(() => {
        void (async () => {
          let path = oldPath;
          try {
            const free = await firstFreeRenamePath(provider, oldPath, name);
            if (requestId !== navigationRequestRef.current) {
              cancelTypedWhileOpening();
              return;
            }
            if (!sameProviderPath(free.path, oldPath)) {
              renamingFromTitleRef.current = true;
              try {
                path = (await renameOpenDocument(basenameOf(free.path))) ?? oldPath;
              } finally {
                renamingFromTitleRef.current = false;
              }
            }
          } catch (error: unknown) {
            showToast(
              'error',
              error instanceof Error ? error.message : 'The document could not be renamed.',
            );
          }
          // Back beneath the title, typing what was held: in the renamed
          // document, or in this one when it kept its name.
          setNewDocumentCaret({ path, at: 'end', retitle: null });
        })();
      }, 0);
    },
    [
      provider,
      selectedFile,
      selectedManagedOutput,
      cancelTypedWhileOpening,
      renameOpenDocument,
      showToast,
    ],
  );
  // The editor toolbar's right slot: the caret for a just-created or
  // just-renamed document, and the title that names a document still only
  // its title.
  const placingNewDocumentCaret =
    newDocumentCaret !== null &&
    selectedFile !== null &&
    sameProviderPath(newDocumentCaret.path, selectedFile);
  const linkingTitle =
    selectedFile !== null &&
    selectedManagedOutput === undefined &&
    isMarkdownFileName(selectedSourceFile ?? selectedFile);
  const retitleOpenDocument =
    pendingRetitle !== null &&
    selectedFile !== null &&
    sameProviderPath(pendingRetitle.path, selectedFile)
      ? pendingRetitle.title
      : null;

  const handlePinnedDocumentRename = useCallback(
    async (document: PinnedDocumentListItem) => {
      if (document.availability === 'missing') {
        await confirmMissingPinnedDocument(document);
        return;
      }

      const oldName = basenameOf(document.path);
      const draft = renameDraft(oldName, 'file');
      const response = await promptForText({
        title: 'Rename document',
        label: 'Document name',
        initialValue: draft.value,
        initialSelection: [0, draft.selectionEnd],
        confirmLabel: 'Rename',
      });
      if (response === null) return;
      const typed = response.trim();
      if (!typed || /[\\/]/.test(typed)) {
        showToast('error', 'Use a document name without slashes.');
        return;
      }
      // Keeps the document's extension, which the pinned list hides.
      const newName = renamedFileName(oldName, typed, 'file');
      if (newName === null) return;

      const parent = dirnameOf(document.path);
      let newPath: string;
      try {
        newPath = parseWorkspacePath(parent ? `${parent}/${newName}` : newName);
      } catch {
        showToast('error', 'Use a valid document name.');
        return;
      }
      if (newPath === document.path) return;

      const access = await acquirePinnedDocumentProvider(document);
      if (access.kind === 'missing-workspace') {
        await confirmMissingPinnedDocument(document);
        return;
      }
      if (access.kind === 'unavailable') {
        setPinnedAvailability(document, 'unknown');
        showToast(
          'error',
          `DocBlocks could not open "${access.workspace.name}". Open that workspace and grant access, then try again.`,
        );
        return;
      }

      try {
        if (!(await pinnedProviderFileExists(access.provider, document.path))) {
          await confirmMissingPinnedDocument(document);
          return;
        }
        const change: FileTreeChange = {
          type: 'move',
          oldPath: document.path,
          newPath,
          kind: 'file',
        };
        const mutate = (options?: FileSystemEntryMoveOptions) =>
          moveFileSystemEntry(access.provider, document.path, newPath, 'file', options);
        if (access.provider === provider && access.workspace.id === activeWorkspaceId) {
          await handleTreeMutation(change, mutate);
          await handleTreeChange(change);
          setExplorerKey((key) => key + 1);
        } else {
          await mutate();
        }
        markRelocatedPinnedDocument(document, newPath);
      } finally {
        if (access.owned) {
          try {
            await getFileSystemProviderV2(access.provider)?.dispose();
          } catch {
            // The rename result is authoritative; cleanup must not turn success into an error.
          }
        }
      }
    },
    [
      acquirePinnedDocumentProvider,
      activeWorkspaceId,
      confirmMissingPinnedDocument,
      handleTreeChange,
      handleTreeMutation,
      markRelocatedPinnedDocument,
      promptForText,
      provider,
      setPinnedAvailability,
      showToast,
    ],
  );

  const handlePinnedDocumentDelete = useCallback(
    async (document: PinnedDocumentListItem) => {
      if (document.availability === 'missing') {
        await confirmMissingPinnedDocument(document);
        return;
      }

      const access = await acquirePinnedDocumentProvider(document);
      if (access.kind === 'missing-workspace') {
        await confirmMissingPinnedDocument(document);
        return;
      }
      if (access.kind === 'unavailable') {
        setPinnedAvailability(document, 'unknown');
        showToast(
          'error',
          `DocBlocks could not open "${access.workspace.name}". Open that workspace and grant access, then try again.`,
        );
        return;
      }

      try {
        if (!(await pinnedProviderFileExists(access.provider, document.path))) {
          await confirmMissingPinnedDocument(document);
          return;
        }
        if (
          !(await confirmDeleteEntry(
            access.workspace.type === 'indexeddb'
              ? 'Move “' + basenameOf(document.path) + '” and its attachments to Recently deleted?'
              : `Delete the document "${basenameOf(document.path)}" and its attachments? Back up the folder first if you need a copy. This cannot be undone.`,
          ))
        ) {
          return;
        }

        const change: FileTreeChange = {
          type: 'delete',
          path: document.path,
          kind: 'file',
        };
        const mutate = async () => {
          if (!(await removePinnedProviderFile(access.provider, document.path))) {
            throw new Error('The document disappeared before it could be deleted.');
          }
        };
        if (access.provider === provider && access.workspace.id === activeWorkspaceId) {
          await handleTreeMutation(change, mutate);
          await handleTreeChange(change);
          setExplorerKey((key) => key + 1);
        } else if (access.workspace.type === 'indexeddb') {
          await moveToRecovery(access.provider, document.path, 'file');
          notifyWorkspaceChanged(access.workspace.id);
        } else {
          await mutate();
        }
        setPinnedAvailability(document, 'missing');
      } finally {
        if (access.owned) {
          try {
            await getFileSystemProviderV2(access.provider)?.dispose();
          } catch {
            // The delete result is authoritative; cleanup must not turn success into an error.
          }
        }
      }
    },
    [
      acquirePinnedDocumentProvider,
      activeWorkspaceId,
      confirmDeleteEntry,
      confirmMissingPinnedDocument,
      handleTreeChange,
      handleTreeMutation,
      notifyWorkspaceChanged,
      provider,
      setPinnedAvailability,
      showToast,
    ],
  );

  const restoreInputRef = useRef<HTMLInputElement>(null);
  const restoreInProgress = useRef(false);
  const handleRestoreBackup = useCallback(
    async (file: File) => {
      if (restoreInProgress.current) {
        showToast('error', 'A backup is already being restored. Please wait.');
        return;
      }
      restoreInProgress.current = true;
      try {
        await documentSession.flush('backup');
        const restored = await restoreBrowserBackup(file);
        setDescriptorRefreshKey((key) => key + 1);
        const first = restored[0];
        if (first && (await handleWorkspaceSelect(first))) {
          await touchWorkspace(first.id).catch(() => undefined);
        }
        showToast(
          'success',
          `Restored ${restored.length} workspace(s) as new copies. Your existing workspaces are unchanged.`,
        );
      } catch (error) {
        showToast(
          'error',
          `Could not restore ${file.name}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        );
      } finally {
        restoreInProgress.current = false;
      }
    },
    [documentSession, handleWorkspaceSelect, showToast],
  );

  const importOrRestore = useCallback(
    async (files: File[]) => {
      const backups = hostSupports('nativeWorkspaces')
        ? []
        : files.filter((file) => /\.zip$/i.test(file.name));
      const documents = files.filter((file) => !backups.includes(file));
      const result = provider ? await importDroppedFiles(documents, provider) : null;
      for (const file of backups) await handleRestoreBackup(file);
      return result;
    },
    [handleRestoreBackup, provider],
  );

  /** Run an import with "Importing …" on screen until it settles. */
  const withImportingNotice = useCallback(
    async <T,>(files: File[], run: () => Promise<T>): Promise<T> => {
      const token = {};
      importingTokenRef.current = token;
      setImportingNotice(importingMessage(files));
      try {
        return await run();
      } finally {
        if (importingTokenRef.current === token) {
          importingTokenRef.current = null;
          setImportingNotice(null);
        }
      }
    },
    [],
  );

  const handleImportFiles = useCallback(
    async (files: File[]) => {
      if (!provider) return;
      const result = await withImportingNotice(files, () => importOrRestore(files));
      if (!result) return;
      notifyWorkspaceChanged(activeWorkspaceId);
      // Refresh file tree so the new markdown files + _files folders show up.
      setExplorerKey((k) => k + 1);
      // A drop that failed used to be indistinguishable from no drop at all.
      const summary = summariseImport(result);
      if (summary) showToast(summary.kind, summary.message);
    },
    [
      activeWorkspaceId,
      notifyWorkspaceChanged,
      provider,
      showToast,
      importOrRestore,
      withImportingNotice,
    ],
  );

  /**
   * Documents dropped onto the editor pane. Same import pipeline as the
   * explorer, with one addition: a single successful import opens straight
   * away, because someone who drags one file onto the page means "open this".
   * `openFirst` opens the first of several too, for the paste-or-drop
   * choices, where the person is waiting to see what they brought.
   */
  const handleImportFilesToEditor = useCallback(
    async (
      files: File[],
      { openAs, openFirst = false }: { openAs?: DocumentOpenView; openFirst?: boolean } = {},
    ) => {
      if (!provider) return;
      const result = await withImportingNotice(files, () => importOrRestore(files));
      if (!result) return;
      notifyWorkspaceChanged(activeWorkspaceId);
      setExplorerKey((k) => k + 1);
      const summary = summariseImport(result);
      if (summary) showToast(summary.kind, summary.message);
      const imported = result.imported;
      const opensOne =
        imported.length === 1 &&
        result.failed.length === 0 &&
        !files.some((file) => /\.zip$/i.test(file.name));
      const first = imported[0];
      if (first && (opensOne || openFirst)) {
        await handleSelect(first.path, 'file', false, openAs);
        if (!summary)
          showToast('success', 'Copy saved in ' + (activeWorkspaceLabel || 'your workspace') + '.');
      }
      return !!first && !result.failed.length && !result.unsupported.length;
    },
    [
      activeWorkspaceId,
      notifyWorkspaceChanged,
      provider,
      showToast,
      handleSelect,
      importOrRestore,
      activeWorkspaceLabel,
      withImportingNotice,
    ],
  );

  // A document dropped on the first-run welcome screen lands on the editor
  // pane beneath it in Write.
  const welcomeScreenShownRef = useRef(welcomeScreenShown);
  welcomeScreenShownRef.current = welcomeScreenShown;
  const editorDropActive = useEditorFileDrop(
    editorAreaRef,
    provider !== null && !sharedSnapshot,
    (files) =>
      void handleImportFilesToEditor(
        files,
        welcomeScreenShownRef.current ? { openFirst: true } : {},
      ),
  );

  /**
   * Make a Markdown document of pasted or dragged-in text, named from what
   * it says, and open it. It is written through the import pipeline, so a
   * name already taken becomes `Name (2).md` instead of replacing anything.
   */
  const createDocumentFromPaste = useCallback(
    async (content: PastedContent, openAs?: DocumentOpenView) => {
      if (!provider) return;
      let markdown: string;
      try {
        markdown = await pastedContentToMarkdown(content);
      } catch {
        showToast('error', 'DocBlocks could not read that text. Try pasting it as plain text.');
        return;
      }
      if (!markdown.trim()) {
        showToast('error', 'There was no text to make a document from.');
        return;
      }
      const name = fileNameForPastedTitle(await titleForPastedMarkdown(markdown));
      const file = new File([markdown], name, { type: 'text/markdown' });
      const result = await importDroppedFiles([file], provider);
      const created = result.imported[0];
      if (!created) {
        showToast(
          'error',
          result.failed[0]?.message
            ? `Could not create the document: ${result.failed[0].message}`
            : 'Could not create the document.',
        );
        return;
      }
      notifyWorkspaceChanged(activeWorkspaceId);
      setExplorerKey((k) => k + 1);
      await handleSelect(created.path, 'file', false, openAs);
      return true;
    },
    [activeWorkspaceId, handleSelect, notifyWorkspaceChanged, provider, showToast],
  );

  // The single-pane toolbar's PDF button opens the export controls' preview.
  // Those controls load lazily, so the button can be tapped before they mount.
  const pdfShortcut = useDeferredShortcut(selectedFile);

  /** The welcome screen's paste-or-drop dialog. */
  const [pasteDialogOpen, setPasteDialogOpen] = useState(false);

  const openWelcomePasteDialog = useCallback(() => {
    setPasteDialogOpen(true);
  }, []);

  const handleEditorChange = useCallback(
    (source: string) => {
      if (!editorSessionScope || sharedSnapshot) return;
      try {
        documentSession.edit(source, editorSessionScope);
      } catch {
        // A close/transition has frozen the session. Do not let a late editor
        // callback create view state that cannot be persisted.
      }
    },
    [documentSession, editorSessionScope, sharedSnapshot],
  );

  const handleRenameWorkspace = useCallback(async () => {
    if (!activeWorkspaceId) return;
    const ws = await getWorkspace(activeWorkspaceId);
    if (!ws) return;
    const newName = await promptForText({
      title: 'Rename workspace',
      label: 'Workspace name',
      initialValue: ws.name,
      confirmLabel: 'Rename',
    });
    if (!newName || newName === ws.name) return;
    await saveWorkspace({ ...ws, name: newName });
    setPinnedDocuments((current) =>
      renamePinnedDocumentWorkspace(current, activeWorkspaceId, newName),
    );
    setDescriptorRefreshKey((key) => key + 1);
  }, [activeWorkspaceId, promptForText]);

  /**
   * Open a loose file or `.dbk` bundle delivered by the OS into a session-only
   * *transient* workspace backed by an in-memory provider. Loose files save
   * straight back to disk; bundles are re-zipped by the session commit target.
   */
  const openTransient = useCallback(
    async (
      req: Extract<OpenRequest, { kind: 'external-file' | 'external-bundle' }>,
      navigationRequestId: number,
    ) => {
      const isCurrent = () => navigationRequestId === navigationRequestRef.current;
      const host = getDocBlocksHost();
      // An external-file OpenRequest can only have come from this bridge.
      const external = host.external;
      if (!external) throw new Error('The host does not expose external resources.');
      const revokeAbandonedResource = () => external.revoke(req.resourceId).catch(() => undefined);
      if (!isCurrent()) {
        await revokeAbandonedResource();
        return;
      }
      const id = `transient-${req.kind}-${req.resourceId}`;
      let mem: MemoryFileSystemProvider;
      try {
        mem = await createMemoryFileSystemProvider(id, req.name);
      } catch (error: unknown) {
        await revokeAbandonedResource();
        throw error;
      }
      if (!isCurrent()) {
        await getFileSystemProviderV2(mem)?.dispose();
        await revokeAbandonedResource();
        return;
      }
      let primaryFile: string;
      let origin: WorkspaceDescriptor['origin'];
      let adoptionStarted = false;
      let opened = false;

      try {
        if (req.kind === 'external-file') {
          const content = await external.readText(req.resourceId);
          if (content === null) {
            throw new Error('The external file is no longer available.');
          }
          if (!isCurrent()) return;
          primaryFile = req.name; // e.g. "notes.md"
          mem.seedText(primaryFile, content);
          origin = { kind: 'loose-file', resourceId: req.resourceId };
        } else {
          const bytes = await external.readBinary(req.resourceId);
          if (!bytes) {
            throw new Error('The external bundle is no longer available.');
          }
          if (!isCurrent()) return;
          const version = await sha256Hex(bytes);
          if (!isCurrent()) return;
          const base = req.name.replace(/\.[^.]+$/, '');
          primaryFile = `${base}.md`;
          const snapshot = await decodeDbkWorkspace(bytes, {
            targetDocumentPath: primaryFile,
          });
          if (!isCurrent()) return;
          mem.replaceContents(snapshot);
          origin = { kind: 'dbk', resourceId: req.resourceId, version };
        }

        adoptionStarted = true;
        opened = await adoptTransientWorkspace({
          id,
          name: req.name,
          provider: mem,
          primaryFile,
          origin,
          push: true,
          navigationRequestId,
        });
      } finally {
        try {
          if (!adoptionStarted) {
            await getFileSystemProviderV2(mem)?.dispose();
          }
        } finally {
          if (!opened) await revokeAbandonedResource();
        }
      }
    },
    [adoptTransientWorkspace],
  );

  /**
   * A phone share or "Open with" lands in the device workspace's Inbox. When
   * there is an Unfiled drawer for it (the open workspace's, or the only one
   * among the other workspaces) it is filed there instead, and this resolves
   * to where it went; null leaves it in the Inbox.
   */
  const fileIncomingShare = useCallback(
    async (
      workspaceId: string,
      path: string,
    ): Promise<{ workspaceId: string; path: string } | null> => {
      if (!mobileHost || !isPhoneInboxPath(workspaceId, path)) return null;
      const openId = openWorkspaceRef.current.workspaceId;
      // A share that launched the app arrives before the index has found the
      // open workspace's markers; the digests know where every drawer was.
      const [workspaces, digests] = await Promise.all([
        homeDigestSources.listWorkspaces().catch(() => []),
        readWorkspaceDigests().catch(() => new Map<string, unknown>()),
      ]);
      const savedDrawers = new Map<string, string>();
      for (const workspace of workspaces) {
        const drawer = parseHomeDigest(digests.get(workspace.id), workspace.id)?.folders.find(
          (folder) => folder.kind === 'unfiled',
        );
        if (drawer) savedDrawers.set(workspace.id, drawer.path);
      }
      const drawer = chooseUnfiledDrawer({
        openWorkspaceId: openId,
        openDrawer: kindFoldersOf(kindFoldersRef.current, 'unfiled')[0]?.path,
        savedDrawers,
      });
      if (!drawer) return null;
      // Both workspaces are opened for this alone unless one is the open one;
      // the Inbox's and the drawer's may also be the same workspace.
      const outcome = await withWorkspaceStorage(DEVICE_WORKSPACE_ID, async (source) => {
        const filing = await withWorkspaceStorage(drawer.workspaceId, (target) =>
          fileIncomingDocument({ source, path, target, folder: drawer.folder }),
        );
        return 'result' in filing ? filing.result : null;
      });
      const filed = 'result' in outcome ? outcome.result : null;
      if (!filed) return null;
      notifyWorkspaceChanged(drawer.workspaceId);
      return { workspaceId: drawer.workspaceId, path: `/${filed}` };
    },
    [mobileHost, homeDigestSources, withWorkspaceStorage, notifyWorkspaceChanged],
  );

  // Subscribe to OS open-file / deep-link requests.
  useEffect(() => {
    const host = maybeGetDocBlocksHost();
    if (!hostSupports('openRequests') || !host) return;
    return host.onOpenRequest((req) => {
      // Claim the navigation when the OS request arrives, before any external
      // file read or bundle decoding. A slower older request can no longer
      // finish after and replace a newer document.
      const requestId = ++navigationRequestRef.current;
      void (
        req.kind === 'workspace-file'
          ? workspaceAuthorityBarrier.wait().then(async () => {
              if (requestId !== navigationRequestRef.current) return null;
              const filed = await fileIncomingShare(req.workspaceId, req.path);
              if (requestId !== navigationRequestRef.current) return null;
              const target = filed ?? req;
              return openFromIds(target.workspaceId, target.path, true, undefined, requestId).then(
                (opened) => {
                  if (!opened && requestId === navigationRequestRef.current) {
                    throw new Error('The requested workspace file is no longer available.');
                  }
                  // Same as a transient open: uncover the requested document.
                  if (opened) closeWelcomeGateway();
                  return opened;
                },
              );
            })
          : openTransient(req, requestId)
      ).catch((error: unknown) => {
        if (requestId !== navigationRequestRef.current) return;
        showToast(
          'error',
          error instanceof Error
            ? 'DocBlocks could not open the requested file: ' + error.message
            : 'DocBlocks could not open the requested file.',
        );
      });
    });
  }, [
    openFromIds,
    openTransient,
    workspaceAuthorityBarrier,
    showToast,
    closeWelcomeGateway,
    fileIncomingShare,
  ]);

  /**
   * Web counterpart of `openTransient`: a `.md` or `.dbk` launched into the
   * installed PWA (File Handling API) arrives as a FileSystemFileHandle.
   * Contents are seeded into the same session-only in-memory workspace;
   * saves write back through the handle (see `createDocumentTarget`).
   */
  const openTransientFromHandle = useCallback(
    async (handle: FileSystemFileHandle) => {
      const name = handle.name;
      const isBundle = /\.(dbk|zip)$/i.test(name);
      // Keyed by file name: relaunching the same file replaces the registry
      // entry instead of piling up session workspaces. Two different files
      // that share a name would collide -- acceptable for session-only state.
      const id = `transient-web-${isBundle ? 'bundle' : 'file'}-${name}`;
      // Ask for write access up front so autosave need not, but never wait on
      // it: Chromium grants read on launch, and a prompt the person ignores
      // must not keep the file from opening. Without fresh user activation
      // this does not ask at all; the save-failure notice asks from a click.
      void requestHandlePermission(handle, 'readwrite').catch(() => undefined);
      const mem = await createMemoryFileSystemProvider(id, name);
      const file = await handle.getFile();
      let primaryFile: string;
      let origin: WorkspaceDescriptor['origin'];
      let adoptionStarted = false;

      try {
        if (!isBundle) {
          primaryFile = name;
          mem.seedText(primaryFile, await file.text());
          origin = { kind: 'web-file', handle, name };
        } else {
          const bytes = await file.arrayBuffer();
          const version = await sha256Hex(bytes);
          const base = name.replace(/\.[^.]+$/, '');
          primaryFile = `${base}.md`;
          const snapshot = await decodeDbkWorkspace(bytes, {
            targetDocumentPath: primaryFile,
          });
          mem.replaceContents(snapshot);
          origin = { kind: 'web-dbk', handle, name, version };
        }

        adoptionStarted = true;
        await adoptTransientWorkspace({
          id,
          name,
          provider: mem,
          primaryFile,
          origin,
          push: true,
        });
      } finally {
        if (!adoptionStarted) await getFileSystemProviderV2(mem)?.dispose();
      }
    },
    [adoptTransientWorkspace],
  );

  // Consume files the OS delivers to the installed PWA (Chromium desktop).
  // launchQueue buffers launch params until a consumer is set, so a
  // post-mount effect is early enough to catch the launching file.
  useEffect(() => {
    if (hostSupports('openRequests') || typeof window === 'undefined') return;
    const launchQueue = window.launchQueue;
    if (!launchQueue) return;
    launchQueue.setConsumer((params) => {
      if (params.files.length === 0) return;
      const handle = params.files[0];
      void openTransientFromHandle(handle).catch((error: unknown) => {
        showToast(
          'error',
          error instanceof Error
            ? 'DocBlocks could not open the launched file: ' + error.message
            : 'DocBlocks could not open the launched file.',
        );
      });
    });
  }, [openTransientFromHandle, showToast]);

  const updateStatusBarVisible =
    viewPreferences.showStatusBar === true && selectedFile !== null && mediaProvider !== null;

  const handleDownloadWorkspace = useCallback(async () => {
    if (!provider) return;
    try {
      await documentSession.flush('backup');
      const [{ MemoryContentContainer }, { containerToZip }] = await Promise.all([
        import('@bendyline/squisq/storage'),
        import('@bendyline/squisq-formats/container'),
      ]);

      const container = new MemoryContentContainer();
      const source = getFileSystemProviderV2(provider);
      if (!source) throw new Error('This workspace does not support complete backups.');
      const workspaces = await appendWorkspaceBackup(container, source, []);
      await finishWorkspaceBackup(container, workspaces);

      const blob = await containerToZip(container, { compression: 'STORE' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName =
        (provider.label || 'workspace').replace(/[^a-z0-9_\- ]/gi, '_').trim() || 'workspace';
      a.download = `${safeName}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to download workspace.');
    }
  }, [provider, documentSession, showToast]);

  /**
   * Bundle every workspace the host can open without further prompting
   * into a single zip, with each workspace nested under its own folder.
   * Native (browser-picked) workspaces whose handle hasn't been re-granted
   * for this session are skipped -- restoring them would require a user
   * gesture per workspace.
   */
  const handleDownloadAllWorkspaces = useCallback(async () => {
    try {
      await documentSession.flush('backup');
      const [{ MemoryContentContainer }, { containerToZip }] = await Promise.all([
        import('@bendyline/squisq/storage'),
        import('@bendyline/squisq-formats/container'),
      ]);

      const electron = hostSupports('nativeWorkspaces');
      const all = await listWorkspaces();
      const candidates = all.filter((w) =>
        electron ? w.type === 'host-native' || w.type === 'transient' : w.type !== 'host-native',
      );
      if (candidates.length === 0) {
        showToast('error', 'No workspaces to download.');
        return;
      }

      const container = new MemoryContentContainer();
      let backupWorkspaces: BackupWorkspace[] = [];
      const skipped: string[] = [];

      for (const ws of candidates) {
        let p: FileSystemProvider | null = null;
        let ownsProvider = false;
        try {
          const transient = getTransientWorkspace(ws.id);
          if (transient) {
            p = transient.provider;
          } else if (ws.type === 'host-native') {
            p = await createHostProviderFromWorkspace(ws);
            ownsProvider = p !== null;
          } else if (ws.type === 'native') {
            // Restore without prompting -- only succeeds when the browser
            // still remembers the granted handle for this origin/session.
            p = await (await loadNativeFileSystem()).restoreNativeFolder(ws.id);
            ownsProvider = p !== null;
          } else {
            p = await createIndexedDbFileSystemProvider(ws.id, ws.name);
            ownsProvider = true;
          }
        } catch (err) {
          console.warn(`Skipping workspace ${ws.name}:`, err);
        }

        if (!p) {
          skipped.push(ws.name);
          continue;
        }

        try {
          const source = getFileSystemProviderV2(p);
          if (!source) throw new Error('This workspace does not support complete backups.');
          backupWorkspaces = await appendWorkspaceBackup(container, source, backupWorkspaces);
        } finally {
          if (ownsProvider) await getFileSystemProviderV2(p)?.dispose();
        }
      }

      if (backupWorkspaces.length === 0) {
        showToast('error', 'No workspaces could be opened for download.');
        return;
      }

      await finishWorkspaceBackup(container, backupWorkspaces);
      const blob = await containerToZip(container, { compression: 'STORE' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `docblocks-workspaces-${localDateStamp(new Date())}.zip`;
      a.click();
      URL.revokeObjectURL(url);

      if (skipped.length > 0) {
        // A dialog, not a toast: this names workspaces the user now has to go
        // re-grant one by one. A list you must act on cannot expire in 3s.
        await acknowledge({
          title: 'Some workspaces were skipped',
          message: `Downloaded ${backupWorkspaces.length} workspace(s). Skipped ${skipped.length} that require re-granting access: ${skipped.join(', ')}.`,
        });
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to download all workspaces.');
    }
  }, [documentSession, acknowledge, showToast]);

  const handleKeepBrowserData = useCallback(async () => {
    if (typeof navigator === 'undefined') return;

    // Every outcome here that ends in "back up your documents" is a dialog:
    // it is standing advice about the durability of the user's work, and a
    // toast that evaporates in 3s is the wrong channel for it. The one
    // outcome that asks nothing of the user -- storage is already persistent
    // -- is a plain success toast.
    const storage = navigator.storage;
    if (!storage || typeof storage.persist !== 'function') {
      await acknowledge({
        title: 'Persistent storage unavailable',
        message:
          'This browser does not support persistent storage requests. Use Back up all workspaces regularly.',
      });
      return;
    }

    try {
      const alreadyPersistent =
        typeof storage.persisted === 'function' ? await storage.persisted() : false;
      if (alreadyPersistent) {
        setBrowserStoragePersistent(true);
        showToast('success', 'DocBlocks browser data is already marked as persistent.');
        return;
      }

      const granted = await storage.persist();
      if (granted) {
        setBrowserStoragePersistent(true);
        await acknowledge({
          title: 'Storage will be kept for longer',
          message:
            'This browser will try to keep DocBlocks data for longer. Keep using Back up all workspaces regularly.',
        });
      } else {
        await acknowledge({
          title: 'Storage request declined',
          message:
            'The browser did not grant permanent storage for DocBlocks. Please try again in a day or two. Meanwhile, use Back up all workspaces regularly.',
        });
      }
    } catch {
      await acknowledge({
        title: 'Storage request failed',
        message:
          'DocBlocks could not request persistent browser storage. Use Back up all workspaces regularly.',
      });
    }
  }, [acknowledge, showToast]);

  // Settings dialog "Storage" row (browser surface): usage/quota estimate.
  const getBrowserStorageEstimate = useCallback(async () => {
    if (typeof navigator === 'undefined') return null;
    const storage = navigator.storage;
    if (!storage || typeof storage.estimate !== 'function') return null;
    try {
      const { usage, quota } = await storage.estimate();
      if (typeof usage !== 'number' || typeof quota !== 'number') return null;
      return { usage, quota };
    } catch {
      return null;
    }
  }, []);

  // Removes the active workspace (gear menu) or any listed one (the picker's
  // row menu). Only removing the active one navigates.
  const handleRemoveWorkspace = useCallback(
    async (workspaceId: string) => {
      const ws = await getWorkspace(workspaceId);
      const removingActive = workspaceId === activeWorkspaceId;
      // Only a browser-local workspace's documents are DocBlocks' to destroy.
      // Folder-backed workspaces (Electron or File System Access) keep their
      // files on the user's disk, so promising the removal is irreversible there
      // would be a lie in the more alarming direction.
      const destroysDocuments = ws?.type === 'indexeddb';
      // A transient workspace with no origin is a shared link's copy: it lives
      // only in this session, with no file behind it. Telling the user "the
      // files on disk will not be deleted" there promised a safety net that
      // does not exist.
      const discardsSharedCopy = ws?.type === 'transient' && !ws.origin;
      const name = ws ? `“${ws.name}”` : 'this workspace';
      const confirmed = await confirmAction({
        title: 'Remove workspace',
        message: destroysDocuments
          ? `Remove ${name}? Its documents are stored only in this browser and will be permanently deleted.`
          : discardsSharedCopy
            ? 'Remove this shared copy? It exists only in this session, so it will be gone unless you first move it into a workspace.'
            : ws?.type === 'transient'
              ? `Remove ${name} from DocBlocks? The file on disk will not be deleted.`
              : `Remove ${name} from DocBlocks? ${
                  ws?.rootPath
                    ? `The folder ${friendlyWorkspaceLocation(ws.rootPath)}`
                    : 'The folder'
                } and its files will not be deleted. You can add it back later with Open Folder.`,
        confirmLabel: 'Remove',
        // Only these cases actually destroy the user's documents.
        destructive: destroysDocuments || discardsSharedCopy,
      });
      if (!confirmed) return;
      // No request-id re-check is needed across this await: unlike the native
      // confirm() it replaces, nothing above claimed a navigation. The id is
      // still taken *after* the user answers, so a navigation that happened
      // while the dialog was open is the one this request supersedes -- exactly
      // the ordering the synchronous version had.
      let requestId = 0;
      if (removingActive) {
        requestId = ++navigationRequestRef.current;
        if (!(await transitionAwayFromDocument(requestId))) return;
      }

      if (ws?.type === 'host-native') {
        try {
          await getDocBlocksHost().workspaces.unregister(workspaceId);
        } catch {
          // ignore -- host cleanup is best-effort
        }
      } else if (ws?.type === 'transient') {
        const origin = ws.origin;
        const externalApi = maybeGetDocBlocksHost()?.external;
        if (externalApi && origin && (origin.kind === 'loose-file' || origin.kind === 'dbk')) {
          try {
            await externalApi.revoke(origin.resourceId);
          } catch {
            // Navigation/destruction also revokes the capability; removal is best effort.
          }
        }
      } else if (ws?.type === 'native') {
        await (await loadNativeFileSystem()).removeDirectoryHandle(workspaceId);
      } else if (ws?.type === 'indexeddb') {
        // A browser-local workspace's documents live in a DocBlocks-owned
        // IndexedDB database. Dropping only the descriptor would strand them:
        // invisible to the user, still charged against the origin quota, and
        // ready to reappear the moment a workspace reuses this id -- which
        // `ensureDefaultWorkspace` does on the very next launch for 'default'.
        await (await loadIndexedDbFileSystem()).deleteIndexedDBWorkspaceData(workspaceId);
      }
      await removeWorkspace(workspaceId);
      forgetJotDraft(workspaceId);
      forgetRecentDocuments(workspaceId);
      for (const document of pinnedDocuments) {
        if (document.workspaceId === workspaceId) {
          setPinnedAvailability(document, 'missing');
        }
      }
      if (!removingActive) {
        // The active workspace is unchanged, so the picker would not reload.
        setDescriptorRefreshKey((key) => key + 1);
        return;
      }
      if (requestId !== navigationRequestRef.current) return;

      const electron = hostSupports('nativeWorkspaces');
      // Switch to most recent remaining workspace or create default
      const remaining = (await listWorkspaces()).filter((w) =>
        electron ? w.type === 'host-native' : w.type !== 'host-native',
      );
      if (remaining.length > 0) {
        const next = remaining[0];
        if (await handleWorkspaceSelect(next)) {
          await touchWorkspace(next.id).catch(() => undefined);
        }
      } else if (electron) {
        const info = await getDocBlocksHost().workspaces.getDefault();
        const descriptor: WorkspaceDescriptor = {
          id: info.id,
          name: info.name,
          type: 'host-native',
          rootPath: info.rootPath,
          lastOpened: new Date().toISOString(),
        };
        await saveWorkspace(descriptor);
        const p = await createHostFileSystemProvider(info.id, info.name, info.rootPath);
        setProvider(p);
        setActiveWorkspaceId(info.id);
        adoptSelectedDocument(null);
        setSelectedFolder(null);
        setFolderEntries([]);
      } else {
        const defaultWs = await ensureDefaultWorkspace();
        const fsProvider = await createIndexedDbFileSystemProvider(defaultWs.id, defaultWs.name);
        setProvider(fsProvider);
        setActiveWorkspaceId(defaultWs.id);
        adoptSelectedDocument(null);
        setSelectedFolder(null);
        setFolderEntries([]);
      }
    },
    [
      activeWorkspaceId,
      adoptSelectedDocument,
      confirmAction,
      handleWorkspaceSelect,
      pinnedDocuments,
      setPinnedAvailability,
      transitionAwayFromDocument,
    ],
  );

  return (
    <div
      ref={shellRef}
      // `db-shell--mobile` is a derived compatibility alias for
      // [data-db-layout='single-pane']: ~20 CSS selectors and the desktop
      // titlebar stylesheet still key off it. One expression emits both, so
      // they cannot drift. New rules use the attribute.
      className={`db-shell${singlePane ? ' db-shell--mobile' : ''}${desktopToolbarWrapped ? ' db-shell--desktop-toolbar-wrapped' : ''}`}
      data-theme={resolvedTheme}
      data-accent={accentColor}
      // `system` is the default and stamps nothing, so the chrome keeps its
      // native `system-ui` stack unless a reader opts into the fixed face.
      data-interface-font={interfaceFont === 'fixed' ? 'fixed' : undefined}
      data-document-status={documentSnapshot.status}
    >
      <GitContext.Provider value={git}>
        {promptDialog}
        {confirmDialog}
        {quickOpenOpen && activeWorkspaceId && (
          <Suspense fallback={null}>
            <QuickOpenDialog
              index={workspaceIndex.index}
              status={workspaceIndex.status}
              workspaceId={activeWorkspaceId}
              activePath={selectedFile}
              recent={quickOpenRecent}
              pins={quickOpenPins}
              focusRequest={quickOpenFocusRequest}
              onOpen={handleQuickOpenChoice}
              onClose={() => setQuickOpenOpen(false)}
            />
          </Suspense>
        )}
        {shortcutsOpen && (
          <Suspense fallback={null}>
            <KeyboardShortcutsDialog onClose={() => setShortcutsOpen(false)} />
          </Suspense>
        )}
        {newDocumentGallery && (
          <NewDocumentGallery
            initialFormat={defaultNewFileFormat}
            folder={newDocumentGallery.folder || null}
            onSettle={(choice) => {
              const { folder } = newDocumentGallery;
              setNewDocumentGallery(null);
              if (choice) void createFromGallery(choice, folder);
            }}
            {...(pageActions
              ? {
                  onStartTasksFolder: () => {
                    const { folder } = newDocumentGallery;
                    setNewDocumentGallery(null);
                    void pageActions.createKindFolder(folder, 'tasks');
                  },
                }
              : {})}
            {...(voiceNotesContext
              ? {
                  onStartVoiceNote: () => {
                    setNewDocumentGallery(null);
                    openVoiceNotes();
                  },
                }
              : {})}
          />
        )}
        {voiceNotesContext && (
          <RecordingChip hidden={shellPage?.kind === 'voice-note'} onOpen={openVoiceNotes} />
        )}
        {trackingPath &&
          pageActions &&
          selectedFile &&
          sameProviderPath(trackingPath, selectedFile) && (
            <Suspense fallback={null}>
              <TrackChecklist
                actions={pageActions}
                source={documentSession.getSnapshot().content}
                path={trackingPath}
                onClose={() => setTrackingPath(null)}
                onCreated={(path) => {
                  setTrackingPath(null);
                  setLastJotTask({ workspace: activeWorkspaceId, path });
                  showToast('success', 'Task added with a link to your document.');
                }}
              />
            </Suspense>
          )}
        {provider &&
          recoverable &&
          recoveryWorkspace &&
          recoveryWorkspace === activeWorkspaceId && (
            <Suspense fallback={null}>
              <RecentlyDeletedDialog
                provider={provider}
                onClose={() => setRecoveryWorkspace(null)}
                onRestored={() => {
                  notifyWorkspaceChanged(activeWorkspaceId);
                  setExplorerKey((key) => key + 1);
                  showToast('success', 'Restored to its original folder.');
                }}
              />
            </Suspense>
          )}
        {pasteDialogOpen && (
          <PasteDocumentDialog
            title="Start from something you have"
            onClose={() => setPasteDialogOpen(false)}
            onContent={async (content) => {
              const saved = await createDocumentFromPaste(content);
              if (saved) setPasteDialogOpen(false);
              return !!saved;
            }}
            onFiles={async (files) => {
              const opened = await handleImportFilesToEditor(files, { openFirst: true });
              if (opened) setPasteDialogOpen(false);
              return !!opened;
            }}
          />
        )}
        {workspaceStartupError && (
          <div className="db-save-toast db-save-toast--error" role="alert" aria-live="assertive">
            {workspaceStartupError}
          </div>
        )}
        {saveToast && (
          <div
            className={'db-save-toast db-save-toast--' + saveToast.kind}
            role={saveToast.kind === 'error' ? 'alert' : 'status'}
            aria-live={saveToast.kind === 'error' ? 'assertive' : 'polite'}
          >
            {saveToast.message}
          </div>
        )}
        {!saveToast && importingNotice && (
          <div className="db-opening-notice" role="status" aria-live="polite">
            <span className="db-ai-spinner" aria-hidden="true" />
            <span>{importingNotice}</span>
          </div>
        )}
        {!saveToast && !importingNotice && <OpeningNotice notice={openingNotice} />}
        {offlineReadyToast && !saveToast && (
          <div className="db-save-toast db-save-toast--success" role="status" aria-live="polite">
            DocBlocks is ready to work offline.
          </div>
        )}
        <DocumentVersionsLayer
          provider={provider}
          session={documentSession}
          snapshot={documentSnapshot}
          documentPath={selectedImage ? null : selectedFile}
          sourcePath={selectedSourceFile}
          theme={resolvedTheme}
          defaultThemeId={workspaceDefaultThemeId}
          mediaProvider={mediaProviderCurrent ? mediaProvider : null}
          heartbeatMs={hostSupports('nativeWorkspaces') ? UNWATCHED_DOCUMENT_HEARTBEAT_MS : null}
          checkDocument={checkOpenDocument}
          onDocumentCreated={handleVersionDocumentCreated}
          onCountChange={setOpenDocumentVersionCount}
          onError={reportVersionsError}
        />
        {/* While the session is about to combine both versions itself, there is
            nothing for the user to decide and nothing to interrupt them with. */}
        {documentSnapshot.conflict &&
          !documentSnapshot.conflict.merging &&
          !showConflictComparison && (
            <DocumentConflictNotice
              recoveredDraft={documentSnapshot.conflict.recoveredDraft === true}
              onResolve={() => setShowConflictComparison(true)}
            />
          )}
        {documentSnapshot.conflict && showConflictComparison && (
          <Suspense fallback={<div role="status">Loading version comparison…</div>}>
            <DocumentConflictDialog
              conflict={documentSnapshot.conflict}
              fileName={selectedSourceFile ?? selectedFile ?? ''}
              theme={resolvedTheme}
              defaultThemeId={workspaceDefaultThemeId}
              mediaProvider={mediaProviderCurrent ? mediaProvider : null}
              readSavedFile={readConflictFile}
              onUseLocal={handleKeepLocalDocument}
              onUseSaved={handleUseExternalDocument}
              // A staged bundle holds more than this text; it is taken or left whole.
              onUseMerged={
                pendingDbkConflictsRef.current.has(documentSnapshot.conflict.targetKey)
                  ? undefined
                  : handleUseMergedDocument
              }
              onClose={() => setShowConflictComparison(false)}
            />
          </Suspense>
        )}
        {storageFull && !documentSnapshot.conflict && (
          <div className="db-storage-full-banner" role="alert">
            <span>
              Browser storage is full -- changes can&rsquo;t be saved. Free up space or back up your
              work now.
            </span>
            <div className="db-storage-full-banner-actions">
              <button type="button" onClick={() => void handleDownloadAllWorkspaces()}>
                Back up all workspaces
              </button>
              <button type="button" onClick={() => setStorageFull(false)}>
                Dismiss
              </button>
            </div>
          </div>
        )}
        {saveFailureNotice && (
          <div className="db-save-failure-banner" role="alert">
            <span>
              {saveFailureNotice.access
                ? saveFailureNotice.access.kind === 'folder'
                  ? `Saving paused: DocBlocks lost access to the “${saveFailureNotice.access.name}” folder. Your edits stay here until it can save.`
                  : `Saving paused: DocBlocks needs permission to save “${saveFailureNotice.access.name}”. Your edits stay here until it can.`
                : 'Saving paused: DocBlocks couldn’t save this document. Your edits stay here until it can.'}
            </span>
            <div className="db-save-failure-banner-actions">
              <button type="button" onClick={() => void handleRetrySave()}>
                {saveFailureNotice.access ? 'Allow access' : 'Try again'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setSaveFailure((current) => (current ? { ...current, dismissed: true } : current))
                }
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {folderAccessRequest && !storageFull && !saveFailureNotice && (
          <div className="db-folder-access-banner" role="status">
            <span>
              {folderAccessRequest.reason === 'missing'
                ? `DocBlocks can no longer find the “${folderAccessRequest.workspace.name}” folder. Choose it again to keep using this workspace.`
                : folderAccessRequest.reason === 'blocked'
                  ? `Your browser is blocking access to the “${folderAccessRequest.workspace.name}” folder. Choose it again to allow access.`
                  : `DocBlocks needs your permission to open the “${folderAccessRequest.workspace.name}” folder again.`}
            </span>
            <div className="db-folder-access-banner-actions">
              {folderAccessRequest.reason === 'needs-permission' && (
                <button type="button" onClick={() => void handleAllowFolderAccess()}>
                  Allow access
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  void chooseFolderAgain(
                    folderAccessRequest.workspace,
                    folderAccessRequest.filePath,
                    folderAccessRequest.view,
                  )
                }
              >
                Choose folder…
              </button>
              <button type="button" onClick={() => setFolderAccessRequest(null)}>
                Not now
              </button>
            </div>
          </div>
        )}
        {isPageTemplateWarningFor(pageTemplateWarning, selectedOutsideIn?.targetPath) &&
          !documentSnapshot.conflict &&
          !storageFull && (
            <div className="db-page-template-banner" role="status">
              <span>
                {pageTemplateWarning.message} Your Markdown is saved;{' '}
                {basenameOf(pageTemplateWarning.targetPath)} will update once this is fixed.
              </span>
              <button
                type="button"
                onClick={() =>
                  setPageTemplateWarning((current) => current && { ...current, dismissed: true })
                }
              >
                Dismiss
              </button>
            </div>
          )}
        {workspaceSettingsOpen && activeWorkspaceDescriptor && (
          <WorkspaceSettingsDialog
            workspace={activeWorkspaceDescriptor}
            globalVersioningPreference={versioningPreference}
            settings={workspaceSettings}
            showVersionHistory={allowVersioning}
            outputsStatus={workspaceOutputs.status}
            onSave={handleSaveWorkspaceSettings}
            onRegenerate={handleRegenerateWorkspaceOutputs}
            onClose={() => setWorkspaceSettingsOpen(false)}
            listPageTemplates={listWorkspacePageTemplates}
          />
        )}
        {/* Main area. Both panes always render; in single-pane the sidebar
          becomes an absolutely-positioned drawer over the editor. */}
        <div className="db-shell-panes" ref={panesRef}>
          {/* Hidden with `visibility`, never unmounted: unmounting tore down
            the file tree's expansion state on every toggle, and unmounting the
            editor pane below tore down Tiptap, Monaco, undo history and scroll
            position with it. `inert` keeps the hidden pane out of the tab order
            and the accessibility tree. */}
          <aside
            ref={sidebarRef}
            className="db-shell-sidebar"
            aria-label="Workspace and files"
            style={singlePane ? undefined : { width: `${sidebarWidth}px` }}
          >
            <div className="db-shell-sidebar-header">
              <AppMenu
                logoUrl={logoUrl}
                logoDarkUrl={logoDarkUrl}
                themePreference={themePreference}
                onThemeChange={handleThemeChange}
                accentColor={accentColor}
                interfaceFont={interfaceFont}
                onInterfaceFontChange={(font) => {
                  setInterfaceFont(font);
                  saveInterfaceFont(font);
                }}
                onAccentColorChange={handleAccentColorChange}
                writeCanvasSettings={writeCanvasSettings}
                onWriteCanvasSettingsChange={handleWriteCanvasSettingsChange}
                proofingPreferences={proofingPreferences}
                onProofingPreferencesChange={handleProofingPreferencesChange}
                quickJot={quickJotSetting}
                versioningPreference={versioningPreference}
                onVersioningPreferenceChange={handleVersioningPreferenceChange}
                searchIndex={
                  workspaceIndexWorker !== undefined && activeWorkspaceId && !transientWorkspace
                    ? {
                        keep: keepSearchIndex,
                        onKeepChange: handleKeepSearchIndexChange,
                        onClear: discardWorkspaceIndex,
                        persistence: workspaceIndex.status.persistence ?? null,
                      }
                    : undefined
                }
                semanticSearch={
                  semanticSearchAvailable
                    ? {
                        enabled: semanticSearchEnabled,
                        onChange: handleSemanticSearchChange,
                        progress: workspaceIndex.semantic,
                        model: hostSemanticSearch.status,
                        onDownload: hostSemanticSearch.prepare,
                        waiting: workspaceIndex.status.phase === 'idle',
                        ...(hostAi && activeWorkspaceId
                          ? {
                              aiGrounding: {
                                enabled: workspaceAiAllowed,
                                onChange: handleWorkspaceGroundingChange,
                                remote: aiProviderRemote,
                                reads: askTools !== undefined,
                              },
                            }
                          : {}),
                      }
                    : undefined
                }
                onOpenWorkspaceSettings={
                  activeWorkspaceDescriptor ? handleOpenWorkspaceSettings : undefined
                }
                // A ZIP of what the browser holds. Where a host owns the
                // workspaces (desktop, the phone apps) every document is
                // already a file in a folder the user can see -- and a phone
                // web view drops the blob download, so the item did nothing.
                onDownloadAllWorkspaces={
                  showBrowserStorageWarning ? handleDownloadAllWorkspaces : undefined
                }
                onRecentlyDeleted={
                  recoverable ? () => setRecoveryWorkspace(activeWorkspaceId) : undefined
                }
                onRestoreBackup={
                  hostSupports('nativeWorkspaces')
                    ? undefined
                    : () => restoreInputRef.current?.click()
                }
                // A phone layout has no keyboard to describe.
                onShowKeyboardShortcuts={singlePane ? undefined : openKeyboardShortcuts}
                onKeepBrowserData={
                  showBrowserStorageWarning && !browserStoragePersistent
                    ? handleKeepBrowserData
                    : undefined
                }
                onInstallApp={installPromptEvent ? handleInstallApp : undefined}
                getStorageEstimate={
                  showBrowserStorageWarning ? getBrowserStorageEstimate : undefined
                }
                storagePersistent={showBrowserStorageWarning ? browserStoragePersistent : undefined}
                appVersion={appVersion}
                appBuildDate={appBuildDate}
                ai={ai}
                speech={speech}
                tray={trayMenu}
                settingsRequest={settingsRequest.count}
                settingsRequestSection={settingsRequest.section}
              />
              {/* Home, Search, Tasks, Ask and the kind folders, as icons right after the logo. */}
              {(shellNavItems.length > 0 || canBrowseWorkspace) && (
                <ShellNav
                  items={shellNavItems}
                  current={currentNavKey}
                  onNavigate={(route) => void showShellRoute(route)}
                  search={
                    canBrowseWorkspace
                      ? {
                          showing: searchMounted && sidebarView === 'search',
                          shortcut: searchShortcut,
                          onToggle: toggleWorkspaceSearch,
                        }
                      : null
                  }
                />
              )}
              <input
                ref={restoreInputRef}
                type="file"
                accept=".zip,application/zip"
                aria-label="Restore workspace backup"
                hidden
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void handleRestoreBackup(file);
                }}
              />
              {canRestoreSplitView && (
                <button
                  className="db-restore-split"
                  onClick={() => updateSidebarPreference('pinned')}
                  aria-label="Restore split view"
                  title="Restore split view"
                >
                  <SplitViewIcon />
                </button>
              )}
              <WindowDragGrip />
            </div>
            {git.available && (
              <Suspense fallback={null}>
                <GitUI
                  onOpenFile={(path) => void handleSelect(path, 'file')}
                  onWorkspaceCloned={handleWorkspaceCloned}
                />
              </Suspense>
            )}
            <FileExplorer
              ref={explorerRef}
              key={explorerKey}
              loading={workspaceStarting}
              issueActions={fileTreeIssueActions}
              // Hidden, not unmounted, while search shows: it keeps its expanded folders.
              className={sidebarView === 'search' ? 'db-sidebar-view--hidden' : undefined}
              // Search is in the header beside Home: it can cover every workspace.
              provider={provider}
              outsideInRender={outsideInRenderRef.current}
              defaultNewFileFormat={defaultNewFileFormat}
              onNewFileFormatUsed={rememberNewFileFormat}
              onRequestNewDocument={handleNewFileIn}
              activeFileVersionCount={selectedFile ? openDocumentVersionCount : null}
              metadataRefreshKey={`${documentSnapshot.targetKey ?? ''}:${documentSnapshot.persistedRevision}`}
              activeWorkspaceId={activeWorkspaceId}
              workspaceName={activeWorkspaceLabel}
              // The workspace picker and its settings lead the files toolbar,
              // below the pinned documents.
              toolbarStart={
                <>
                  <WorkspacePicker
                    activeWorkspaceId={activeWorkspaceId}
                    activeWorkspaceLabel={activeWorkspaceLabel}
                    loading={workspaceStarting}
                    refreshKey={descriptorRefreshKey}
                    onSelect={handleWorkspaceSelect}
                    onOpenFolder={handleOpenFolder}
                    onCloneRepository={
                      git.available ? () => git.openDialog({ kind: 'clone' }) : undefined
                    }
                    onRemoveWorkspace={(workspace) => void handleRemoveWorkspace(workspace.id)}
                    listMissingWorkspaces={listMissingWorkspaces}
                  />
                  <WorkspaceSettingsButton
                    onSettings={handleOpenWorkspaceSettings}
                    onRename={handleRenameWorkspace}
                    onDownload={handleDownloadWorkspace}
                    onRemove={() => {
                      if (activeWorkspaceId) void handleRemoveWorkspace(activeWorkspaceId);
                    }}
                  />
                </>
              }
              activeFilePath={selectedFile}
              sortMode={fileExplorerSortMode}
              hiddenPaths={hiddenOutputPaths}
              kindFolders={workspaceTasks.kindFolders}
              folderContents={indexedFolderContents}
              onSortModeChange={handleFileExplorerSortModeChange}
              pinnedDocuments={pinnedDocumentItems}
              pinnedPaths={activeWorkspacePinnedPaths}
              onPinnedDocumentSelect={(document) => void handlePinnedDocumentSelect(document)}
              onPinnedDocumentUnpin={unpinDocument}
              onPinnedDocumentRename={handlePinnedDocumentRename}
              onPinnedDocumentDelete={handlePinnedDocumentDelete}
              onTogglePin={handleTogglePin}
              onSelect={handleSelect}
              onOpenWorkspaceFolder={
                hostSupports('openWorkspaceFolder') && nativeWorkspaceId
                  ? handleOpenWorkspaceFolder
                  : undefined
              }
              actionsForEntry={actionsForEntry}
              onTreeMutation={handleTreeMutation}
              onTreeChange={handleTreeChange}
              onImportFiles={sharedSnapshot ? undefined : handleImportFiles}
              readOnly={sharedSnapshot}
              recoverable={recoverable}
              confirmDelete={confirmDeleteEntry}
              moveDestinations={
                activeWorkspaceDescriptor?.type === 'transient'
                  ? transientMoveDestinations
                  : undefined
              }
              onMoveToWorkspace={
                activeWorkspaceDescriptor?.type === 'transient' && !sharedSnapshot
                  ? handleMoveTransientWorkspace
                  : undefined
              }
            />
            {searchMounted && !searchingHome && (
              <Suspense fallback={null}>
                <WorkspaceSearchPanel
                  index={workspaceIndex.index}
                  status={workspaceIndex.status}
                  hidden={sidebarView !== 'search'}
                  focusRequest={searchFocusRequest}
                  textStore={searchTextStore}
                  onOpen={handleSearchOpen}
                  onShowFiles={() => setSidebarView('files')}
                  semantic={semanticSearchEnabled ? workspaceIndex.semantic : null}
                  scope={searchScope}
                />
              </Suspense>
            )}
            {git.available && git.pendingGrant && (
              <Suspense fallback={null}>
                <GitGrantNotice />
              </Suspense>
            )}
            {activeWorkspaceId !== null &&
              deletedWithAppIds.has(activeWorkspaceId) &&
              hostSupports('workspaceFolderPicker') && (
                <DeviceStorageNotice
                  onMove={() => void handleMoveToFolder()}
                  moving={movingToFolder}
                />
              )}
            {/* Under the files, above the footer: it grows upward as lines are added.
                Outside the file list, which remounts often and would lose what was typed. */}
            {lastJotTask && lastJotTask.workspace === activeWorkspaceId && (
              <div className="db-copy-notice">
                <button
                  className="db-page-link"
                  onClick={() => {
                    setLastJotTask(null);
                    void handleSelect('/' + lastJotTask.path.replace(/^\/+/, ''), 'file');
                  }}
                >
                  View task
                </button>
                <button
                  aria-label="Dismiss task shortcut"
                  className="db-page-link"
                  onClick={() => setLastJotTask(null)}
                >
                  Dismiss
                </button>
              </div>
            )}
            {quickJotVisible && quickJotActions && (
              <QuickJot
                key={activeWorkspaceId ?? ''}
                {...(activeWorkspaceId && !transientWorkspace
                  ? { workspaceId: activeWorkspaceId }
                  : {})}
                createsTasksFolder={!offersQuickJotTask}
                actions={quickJotActions}
                today={today}
                dictation={
                  allowDictation && speech && speechInput
                    ? {
                        provider: speechInput,
                        speech,
                        onOpenSettings: openDictationSettings,
                      }
                    : null
                }
                onDictatingChange={setQuickJotDictating}
              />
            )}
            <div className="db-shell-sidebar-footer">
              {/* Site links belong to the browser build; the apps reach Docs
                  from the app menu. Every surface keeps Report issue: Google
                  Play's AI-generated content policy requires an in-app way to
                  report content. */}
              {hostEnvironment === null && (
                <>
                  <a href="https://docblocks.com/docs/" target="_blank" rel="noopener noreferrer">
                    Docs
                  </a>
                  <span className="db-shell-sidebar-footer-separator" aria-hidden="true">
                    &bull;
                  </span>
                  <a href="https://docblocks.com/terms/" target="_blank" rel="noopener noreferrer">
                    Terms
                  </a>
                  <span className="db-shell-sidebar-footer-separator" aria-hidden="true">
                    &bull;
                  </span>
                </>
              )}
              <a href={issueReportUrl} target="_blank" rel="noopener noreferrer">
                Report issue
              </a>
              {showBrowserStorageWarning && (
                <>
                  {/* The one backup action in view while the browser holds the
                      documents. It shares the app menu's name, and is a real
                      button at the footer's end rather than one more 11px
                      link in the row. */}
                  <button
                    type="button"
                    className="db-shell-sidebar-footer-action"
                    onClick={() => void handleDownloadAllWorkspaces()}
                    aria-label="Back up all workspaces"
                    title="Browsers can clear site data. Download a backup of every workspace."
                  >
                    <BackupIcon />
                    Back up
                  </button>
                </>
              )}
            </div>
            <div className="db-sidebar-collapse-preview" aria-hidden="true">
              <span className="db-sidebar-collapse-preview-icon">
                <CollapseSidebarGlyph />
              </span>
              <span className="db-sidebar-collapse-preview-label">Release to hide files</span>
            </div>
          </aside>

          {/* Resize handle between sidebar and editor -- there is nothing to
            resize while the sidebar is a drawer. */}
          {!singlePane && (
            <div
              className="db-shell-sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              onPointerDown={handleResizerPointerDown}
            />
          )}

          {singlePane && (
            <div
              ref={scrimRef}
              className="db-shell-scrim"
              aria-hidden={true}
              onPointerDown={() => setMobileShowEditor(true)}
            />
          )}

          {/* Editor area. Always mounted; the drawer overlays it. */}
          <main
            ref={editorAreaRef}
            aria-label="Document editor"
            className={[
              'db-shell-editor-area',
              updateAvailable && onApplyUpdate && updateStatusBarVisible
                ? 'db-shell-editor-area--has-update'
                : '',
              editorDropActive ? 'db-shell-editor-area--drop-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {/* `display: contents`: a box-less wrapper the welcome screen can
              make inert without changing the editor area's flex layout. */}
            <div ref={welcomeCoveredRef} className="db-shell-editor-content">
              {sharedSnapshot && selectedFile && (
                <SharedCopyNotice
                  key={activeWorkspaceId}
                  destinations={transientMoveDestinations}
                  save={handleMoveTransientWorkspace}
                />
              )}
              {selectedFile && mediaProvider ? (
                <>
                  {selectedManagedOutput === 'catalog-html' ? (
                    <SessionCatalogPage
                      session={documentSession}
                      fileName={basenameOf(selectedFile)}
                      onOpenSettings={
                        activeWorkspaceDescriptor ? handleOpenWorkspaceSettings : undefined
                      }
                      onBack={singlePane ? openDrawer : undefined}
                    />
                  ) : (
                    <GeneratedFileFrame
                      kind={selectedManagedOutput}
                      onOpenSettings={
                        activeWorkspaceDescriptor ? handleOpenWorkspaceSettings : undefined
                      }
                      onBack={singlePane ? openDrawer : undefined}
                    >
                      <Suspense
                        fallback={
                          <div className="db-shell-empty" role="status">
                            Loading your document&hellip;
                          </div>
                        }
                      >
                        {editorGenerationSettled && mediaProviderCurrent && (
                          <EditorErrorBoundary resetKey={`${selectedFile}-${editorKey}`}>
                            <EditorShell
                              key={`${selectedFile}-${editorKey}`}
                              // Read when the editor mounts, which every change of
                              // text from outside the editor causes (a new generation).
                              initialMarkdown={documentSession.getSnapshot().content}
                              readOnly={
                                sharedSnapshot ||
                                selectedImage !== undefined ||
                                selectedManagedOutput !== undefined ||
                                (selectedOutsideIn !== null && !selectedOutsideInEditingEnabled)
                              }
                              initialView={initialView}
                              // At compact width the centred page column and its page
                              // padding waste most of a 390px screen. Squisq already
                              // exposes both switches; below 720px it is also auto-hiding
                              // its outline and inline preview, so these agree with the
                              // density it has already chosen for itself.
                              fullWidth={formFactor.widthClass === 'compact'}
                              thinMargins={formFactor.widthClass === 'compact'}
                              defaultViewportPreset={defaultPreviewViewportPreset}
                              articleId={selectedFile}
                              // Outside-in documents navigate/export as their rendered
                              // file, but Squisq edits the hidden Markdown companion.
                              // Passing `report.csv` here classifies the editor as a
                              // raw data/code surface and suppresses Write + data cards.
                              fileName={selectedSourceFile ?? selectedFile}
                              imageSrc={selectedImageUrl}
                              imageAlt={basenameOf(selectedFile)}
                              imageMode={
                                imageEditorContainer && handleImageWriteBack ? 'edit' : 'view'
                              }
                              imageEditorContainer={imageEditorContainer}
                              onImageWriteBack={handleImageWriteBack}
                              saveCoverImageOutput={saveRenderedImageOutput}
                              saveDashboardImageOutput={saveRenderedImageOutput}
                              saveMediaEditOutput={saveRenderedImageOutput}
                              onChange={handleEditorChange}
                              onLinkClick={handleEditorLinkClick}
                              wikiLinks={wikiLinks}
                              colorScheme={resolvedTheme}
                              // Documents that name no theme preview -- and so
                              // export -- in the workspace's default theme.
                              defaultThemeId={workspaceDefaultThemeId}
                              defaultThemeLabel="Workspace default"
                              {...editorPageTemplateProps(pageTemplates)}
                              {...editorDocumentHeaderProps(documentHeader)}
                              writeCanvasSettings={editorWriteCanvasSettings}
                              height="100%"
                              placeholder={editorPlaceholder}
                              outlineWidth={280}
                              mediaProvider={mediaProvider}
                              mediaEditRenders={mediaEditRenders}
                              calcEngineFactory={calcEngineFactory}
                              proofing={proofing}
                              proofingDefaultEnabled={proofingDefaultEnabled}
                              proofingSpellingEnabled={proofingPreferences.spelling}
                              proofingGrammarEnabled={proofingPreferences.grammar}
                              proofingIgnoreStore={effectiveProofingIgnoreStore}
                              showCodeCopyButton={showCodeCopyButton}
                              onCopyCode={onCopyCode}
                              allowRecording={allowRecording}
                              speechInput={
                                allowDictation && !quickJotDictating ? speechInput : null
                              }
                              allowPresentationWindow={allowPresentationWindow}
                              allowPresentationFullscreen={allowPresentationFullscreen}
                              allowNarratePopOut={allowNarratePopOut}
                              documentLinkProvider={documentLinkProvider}
                              workspaceContainer={versionsContainer ?? undefined}
                              // An editable image keeps its history in its own
                              // companion; Squisq builds no text history for it.
                              allowVersioning={
                                (selectedImage === undefined || selectedImageEditable) &&
                                effectiveVersioning
                              }
                              viewPreferences={editorViewPreferences}
                              onViewPreferencesChange={handleViewPreferencesChange}
                              findMode={findMode}
                              onFindModeChange={handleFindModeChange}
                              findRequest={editorFindRequest}
                              navigationSheet={navigationSheet}
                              onNavigationSheetChange={setNavigationSheet}
                              viewMenuNavigation={viewMenuNavigation}
                              versionBasename={
                                versionBasename ?? stripExtension(basenameOf(selectedFile))
                              }
                              versioningPrunePolicy={effectivePrunePolicy}
                              versioningAutoSaveIdleMs={versioningAutoSaveIdleMs}
                              onSaveVersion={onSaveVersion}
                              statusBarSlotRight={statusBarSlotRight}
                              sidePanelSlot={
                                ai &&
                                aiPanel &&
                                selectedImage === undefined &&
                                (selectedOutsideIn === null || selectedOutsideInEditingEnabled) ? (
                                  <Suspense fallback={null}>
                                    {aiPanel === 'review' ? (
                                      <AiReviewPanel ai={ai} onClose={() => setAiPanel(null)} />
                                    ) : aiPanel === 'ask' ? (
                                      <AiAskPanel
                                        sessionHolder={askSessionRef}
                                        access={askAccess}
                                        ai={hostAi ?? ai}
                                        findPassages={askFindPassages}
                                        notice={askNotice}
                                        coverage={askCoverage}
                                        save={saveAskTurn}
                                        {...(askChats ? { chats: askChats } : {})}
                                        onOpenNote={handleOpenCitedNote}
                                        onSaveNote={handleSaveAnswerNote}
                                        onClose={() => setAiPanel(null)}
                                        facts={askFacts}
                                        {...(askActions ? { actions: askActions } : {})}
                                        {...(askTools ? { tools: askTools } : {})}
                                        {...(askChangeTarget
                                          ? { changeTarget: askChangeTarget }
                                          : {})}
                                        onOpenPath={openAskPath}
                                        onChangeAccepted={recordAskChange}
                                      />
                                    ) : aiPanel === 'images' ? (
                                      <AiImagePanel ai={ai} onClose={() => setAiPanel(null)} />
                                    ) : (
                                      <AiIllustratePanel ai={ai} onClose={() => setAiPanel(null)} />
                                    )}
                                  </Suspense>
                                ) : undefined
                              }
                              toolbarSlotLeft={
                                <>
                                  {singlePane && (
                                    <button
                                      className="db-mobile-back"
                                      onClick={() => setMobileShowEditor(false)}
                                      aria-label="Show file list"
                                    >
                                      <span className="db-mobile-files-icon">
                                        <FolderGlyph />
                                      </span>
                                    </button>
                                  )}
                                  <DocumentTitleField
                                    fileName={basenameOf(selectedFile)}
                                    onRename={handleRenameOpenDocument}
                                    // Generated outputs are rewritten under their
                                    // configured name on the next build.
                                    readOnly={sharedSnapshot || selectedManagedOutput !== undefined}
                                    naming={
                                      namingDocument !== null &&
                                      sameProviderPath(namingDocument.path, selectedFile)
                                    }
                                    takeTypedText={takeTypedWhileOpening}
                                    onNamingDone={handleNamingDone}
                                    onNamingCommit={holdKeysAfterNaming}
                                  />
                                  {singlePane && pdfWorkerSrc && !selectedImage && (
                                    <button
                                      type="button"
                                      className="db-pdf-shortcut"
                                      aria-label="Preview PDF"
                                      onClick={pdfShortcut.run}
                                    >
                                      PDF
                                    </button>
                                  )}
                                </>
                              }
                              summarizationAssistant={presentationAssistant}
                              studyAssistant={studyAssistant}
                              toolbarSlotQuickTools={
                                <>
                                  {canFind && (
                                    <FindButton
                                      active={findMode}
                                      onActiveChange={handleFindModeChange}
                                      shortcutLabel={findShortcut}
                                    />
                                  )}
                                  {/* Restore split view -- offered only where the
                          viewport can actually hold both panes. Pinning is
                          persisted, so an iPad user sets it once. */}
                                  {canRestoreSplitView && (
                                    <button
                                      className="db-restore-split"
                                      onClick={() => updateSidebarPreference('pinned')}
                                      aria-label="Restore split view"
                                      title="Restore split view"
                                    >
                                      <SplitViewIcon />
                                    </button>
                                  )}
                                </>
                              }
                              toolbarSlotDocumentActions={
                                <>
                                  {ai && (
                                    <Suspense fallback={null}>
                                      <AiToolbarControl
                                        ai={ai}
                                        readOnly={
                                          selectedImage !== undefined ||
                                          (selectedOutsideIn !== null &&
                                            !selectedOutsideInEditingEnabled)
                                        }
                                        openPanel={aiPanel}
                                        onOpenPanel={setAiPanel}
                                        onOpenSettings={openAiSettings}
                                        canAskWorkspace
                                        invite={aiInvitation.invite}
                                        onAcceptInvite={() => void acceptAiInvitation()}
                                        onDeclineInvite={declineAiInvitation}
                                        {...(autoVideoHost ? { autoVideo: autoVideoHost } : {})}
                                      />
                                    </Suspense>
                                  )}
                                  {speech && (
                                    <Suspense fallback={null}>
                                      <TextFromNarration
                                        speech={speech}
                                        ai={ai ?? undefined}
                                        allowRecording={allowRecording}
                                        readOnly={
                                          selectedImage !== undefined ||
                                          selectedManagedOutput !== undefined ||
                                          (selectedOutsideIn !== null &&
                                            !selectedOutsideInEditingEnabled)
                                        }
                                        onOpenSettings={openDictationSettings}
                                      />
                                      {hostSupports('speechOutput') ? (
                                        <SpeechToolbarControl
                                          speech={speech}
                                          onOpenSettings={openNarrationSettings}
                                          readOnly={
                                            selectedImage !== undefined ||
                                            (selectedOutsideIn !== null &&
                                              !selectedOutsideInEditingEnabled)
                                          }
                                        />
                                      ) : (
                                        <SpeechMenuBridge />
                                      )}
                                    </Suspense>
                                  )}
                                  {git.repo && (
                                    <Suspense fallback={null}>
                                      <GitToolbarControl selectedFile={selectedFile} />
                                    </Suspense>
                                  )}
                                  <ExportToolbarControls
                                    pdfWorkerSrc={pdfWorkerSrc}
                                    pdfShortcut={pdfShortcut.attach}
                                    selectedFile={selectedFile}
                                    mediaContainer={mediaContainerRef.current}
                                    workspaceContainer={versionsContainer}
                                    mediaProvider={mediaProvider}
                                    mediaEditRenders={mediaEditRenders}
                                    destinationAdapter={exportDestinationAdapter}
                                    colorScheme={resolvedTheme}
                                    videoExportPalette={DOCBLOCKS_VIDEO_EXPORT_PALETTE}
                                    ffmpegWasm={ffmpegWasm}
                                    initialSharedMode={initialSharedMode}
                                    defaultThemeId={workspaceDefaultThemeId}
                                    {...(speech ? { speech } : {})}
                                  />
                                </>
                              }
                              toolbarSlotAfterActions={
                                writeViewRequested ? (
                                  <Suspense fallback={null}>
                                    <ShowWriteView onShown={clearWriteViewRequest} />
                                  </Suspense>
                                ) : undefined
                              }
                              toolbarSlotRight={
                                placingNewDocumentCaret || linkingTitle ? (
                                  <>
                                    {placingNewDocumentCaret && (
                                      <Suspense fallback={null}>
                                        <NewDocumentCaret
                                          onPlaced={clearNewDocumentCaret}
                                          takeTypedText={takeTypedWhileOpening}
                                          retitle={newDocumentCaret.retitle}
                                          at={newDocumentCaret.at}
                                        />
                                      </Suspense>
                                    )}
                                    {linkingTitle && (
                                      <Suspense fallback={null}>
                                        <LinkedTitle
                                          onRetitled={handleLinkedTitle}
                                          retitle={retitleOpenDocument}
                                          onRetitleDone={clearPendingRetitle}
                                        />
                                      </Suspense>
                                    )}
                                  </>
                                ) : undefined
                              }
                            />
                          </EditorErrorBoundary>
                        )}
                      </Suspense>
                    </GeneratedFileFrame>
                  )}
                </>
              ) : selectedFolder && selectedKindFolder && shellPageContext ? (
                <Suspense fallback={<div className="db-shell-empty">Loading…</div>}>
                  <KindFolderPage context={shellPageContext} folder={selectedKindFolder} />
                </Suspense>
              ) : selectedFolder && !chatsFolderShowsAsk ? (
                <div className="db-folder-view">
                  {singlePane && (
                    <button className="db-mobile-back" onClick={() => setMobileShowEditor(false)}>
                      <span className="db-mobile-files-icon">
                        <FolderGlyph />
                      </span>
                      Back to files
                    </button>
                  )}
                  <div className="db-folder-view-header">
                    <span className="db-folder-view-icon">
                      <FolderGlyph />
                    </span>
                    <span className="db-folder-view-path">{selectedFolder}</span>
                  </div>
                  {visibleFolderEntries.length === 0 ? (
                    <p className="db-folder-view-empty">This folder is empty.</p>
                  ) : (
                    <ul className="db-folder-view-list">
                      {visibleFolderEntries.map((entry) => (
                        <li
                          key={entry.path}
                          className="db-folder-view-item"
                          onClick={() => handleSelect(entry.path, entry.kind)}
                        >
                          <span className="db-folder-view-item-icon">
                            {entry.kind === 'directory' ? <FolderGlyph /> : <FileGlyph />}
                          </span>
                          {entry.name}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : ai && (chatsFolderShowsAsk || shellPage?.kind === 'ask') ? (
                // One branch for both ways in, so moving between the Ask
                // place and the chats folder keeps the same page mounted.
                <Suspense fallback={<div className="db-shell-empty">Loading…</div>}>
                  <AskPage
                    sessionHolder={askSessionRef}
                    access={askAccess}
                    ai={hostAi ?? ai}
                    findPassages={askFindPassages}
                    notice={askNotice}
                    coverage={askCoverage}
                    save={saveAskTurn}
                    {...(askChats ? { chats: askChats } : {})}
                    onOpenNote={handleOpenCitedNote}
                    onSaveNote={handleSaveAnswerNote}
                    onClose={() => void showShellRoute({ kind: 'home' })}
                    facts={askFacts}
                    {...(askActions ? { actions: askActions } : {})}
                    {...(askTools ? { tools: askTools } : {})}
                    {...(askChangeTarget ? { changeTarget: askChangeTarget } : {})}
                    onOpenPath={openAskPath}
                    onChangeAccepted={recordAskChange}
                    singlePane={singlePane}
                    onShowFiles={() => setMobileShowEditor(false)}
                  />
                </Suspense>
              ) : shellPage && shellPage.kind !== 'ask' && shellPageContext ? (
                <Suspense fallback={<div className="db-shell-empty">Loading…</div>}>
                  <ShellPage
                    context={
                      shellPage.kind === 'home' && pageActions
                        ? {
                            ...shellPageContext,
                            startWork,
                            searchResults: searchingHome ? (
                              <Suspense fallback={<p role="status">Searching…</p>}>
                                <WorkspaceSearchPanel
                                  inline
                                  index={workspaceIndex.index}
                                  status={workspaceIndex.status}
                                  hidden={false}
                                  focusRequest={0}
                                  textStore={searchTextStore}
                                  onOpen={handleSearchOpen}
                                  onShowFiles={() => homeSearch.input('')}
                                  scope={searchScope}
                                />
                              </Suspense>
                            ) : null,
                          }
                        : shellPageContext
                    }
                    route={shellPage}
                  />
                </Suspense>
              ) : (
                <div className="db-shell-empty db-shell-empty--workspace">
                  {singlePane && (
                    <button className="db-mobile-back" onClick={() => setMobileShowEditor(false)}>
                      <span className="db-mobile-files-icon">
                        <FolderGlyph />
                      </span>
                      Back to files
                    </button>
                  )}
                  <div className="db-workspace-empty-content">
                    <span className="db-workspace-empty-icon" aria-hidden="true">
                      <FileGlyph />
                    </span>
                    <h1>{activeWorkspaceDescriptor?.name ?? 'Workspace'}</h1>
                    <p>Choose a Markdown document from the sidebar, or create a new one.</p>
                    <div className="db-workspace-empty-actions">
                      <button type="button" onClick={() => void handleNewFile()}>
                        New document
                      </button>
                      <button
                        type="button"
                        className="db-workspace-empty-secondary"
                        onClick={() => void handleNewFolder()}
                      >
                        New folder
                      </button>
                      {/* Either the host can pick a folder, or the browser can. */}
                      {(hostSupports('workspaceFolderPicker') ||
                        typeof (globalThis as { showDirectoryPicker?: unknown })
                          .showDirectoryPicker === 'function') && (
                        <button
                          type="button"
                          className="db-workspace-empty-secondary"
                          onClick={() => void handleOpenFolder()}
                        >
                          Open a folder
                        </button>
                      )}
                    </div>
                    {/* Only browser storage has the sidebar Back up action. */}
                    {showBrowserStorageWarning && (
                      <p className="db-workspace-empty-hint">
                        Use the sidebar backup action to keep a portable copy of this workspace.
                      </p>
                    )}
                    {recentlyEditedHere.length > 0 && (
                      <section className="db-workspace-empty-recent" aria-label="Recently edited">
                        <h2 className="db-workspace-empty-recent-title">Recently edited</h2>
                        <RecentDocumentCards
                          name={activeWorkspaceDescriptor?.name ?? 'Workspace'}
                          documents={recentlyEditedHere}
                          onOpen={(path) => void handleSelect(`/${path}`, 'file')}
                        />
                      </section>
                    )}
                  </div>
                </div>
              )}
              <UpdateAvailableNotice
                available={updateAvailable}
                onApplyUpdate={onApplyUpdate}
                blocked={documentSnapshot.conflict !== null || storageFull}
                statusBarVisible={updateStatusBarVisible}
              />
            </div>
            {welcomeScreenShown && (
              <WelcomeScreen
                startWork={startWork}
                onCreateDocument={handleNewFile}
                onTour={handleTourWelcome}
                onDismiss={handleTourWelcome}
                onBringContent={openWelcomePasteDialog}
                onPasteContent={(content) => void createDocumentFromPaste(content)}
                onDropFiles={(files) =>
                  void handleImportFilesToEditor(files, {
                    openFirst: true,
                  })
                }
                offerApps={hostEnvironment === null}
                greeting={firstRunGreeting}
              />
            )}
          </main>
        </div>
        {/* Outside the panes, so the drawer's edge swipe never sees its touches. */}
        {compactWelcomeShown && (
          <CompactWelcomeScreen
            startWork={startWork}
            onCreateDocument={() => void handleNewFile()}
            onTour={() => {
              closeWelcomeGateway();
              setMobileShowEditor(true);
            }}
            onDismiss={closeWelcomeGateway}
            onBringContent={openWelcomePasteDialog}
            greeting={firstRunGreeting}
          />
        )}
      </GitContext.Provider>
    </div>
  );
}
