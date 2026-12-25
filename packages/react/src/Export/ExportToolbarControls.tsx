/**
 * ExportToolbarControls — toolbar-right slot content.
 *
 * Renders an export/share menu on the right side of the toolbar containing
 * document export, sharing, and video export actions.
 *
 * Must be rendered inside <EditorProvider> so useEditorContext() works.
 */

import {
  lazy,
  Suspense,
  useState,
  useImperativeHandle,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  type ComponentType,
} from 'react';
import { createPortal } from 'react-dom';
import {
  useEditorContext,
  usePreviewSettings,
  usePreviewSettingsOptional,
} from '@bendyline/squisq-editor-react';
import type { SharedDocumentMode } from '@bendyline/docblocks/share';
import { readFrontmatterThemeId } from '@bendyline/squisq/markdown';
import { getThemeSummaries } from '@bendyline/squisq/schemas';
import type { MediaProvider } from '@bendyline/squisq/schemas';
import type { ContentContainer } from '@bendyline/squisq/storage';
import type { DisplayMode } from '@bendyline/squisq-react';
import type { FfmpegWasmLoadConfig } from '@bendyline/squisq-video';
import type { VideoExportModalProps } from '@bendyline/squisq-video-react';
import type { MediaEditRenderManager } from '@bendyline/squisq-video-react/media-edit';
import type { DocBlocksHostSpeechAPI } from '@bendyline/docblocks/host';
import type { ExportOptions } from './export-options.js';
import {
  FORMAT_EXTENSIONS,
  frontmatterTransformId,
  loadLastExportOptions,
  resolveExportDialogInitial,
  saveExportOptions,
} from './export-options.js';
import type { ExportBlobSaver, ExportConverterOverrides } from './run-export.js';
import { browserSaveMode, saveActionLabel } from './browser-save.js';
import { buildExportFilename } from './export-filename.js';
import { exportHeading } from './export-heading.js';
import { hostErrorDetail } from './host-error.js';
import { PdfReplacementsError, PresentationInvalidError } from './export-errors.js';
import { createImageSaveOutput } from './image-save.js';
import { OpenAfterSaveCheckbox } from './OpenAfterSaveCheckbox.js';
import { loadOpenAfterExport, saveOpenAfterExport } from '../preferences/export.js';
import { loadTransformStyleSummaries, type ExportSummaryOption } from './transform-summaries.js';
import { buildVideoExportDoc, videoExportFileBaseName } from './video-export-doc.js';
import { Dialog } from '../components/Dialog.js';
import { useMenuKeyboard } from '../components/useMenuKeyboard.js';
import { useDocumentActionMenu } from '../components/useDocumentActionMenu.js';

const ExportDialog = lazy(() =>
  import('./ExportDialog.js').then((module) => ({ default: module.ExportDialog })),
);
const ShareDialog = lazy(() =>
  import('./ShareDialog.js').then((module) => ({ default: module.ShareDialog })),
);

let runExportModulePromise: Promise<typeof import('./run-export.js')> | null = null;

function loadRunExportModule(): Promise<typeof import('./run-export.js')> {
  runExportModulePromise ??= import('./run-export.js');
  return runExportModulePromise;
}

export interface ExportToolbarControlsProps {
  pdfWorkerSrc?: string | undefined;
  pdfShortcut?: React.Ref<() => void>;
  /** Currently selected file path — used to derive the download filename. */
  selectedFile: string | null;
  /** Media container for resolving images during export. */
  mediaContainer?: ContentContainer | null;
  /**
   * Document-scoped container used to resolve narration timing sidecars.
   * Video preview and export must use the same audio-mapping projection so
   * recorded narration, camera media, and block transitions share one clock.
   */
  workspaceContainer?: ContentContainer | null;
  /** Active document media provider used to preload audio and video export assets. */
  mediaProvider?: MediaProvider | null;
  /**
   * Processed-audio renders for media-edit recipes. Video export waits for
   * pending renders and mixes the processed audio in place of the original.
   */
  mediaEditRenders?: MediaEditRenderManager | null;
  /** The host's speech API; when present the menu offers "Export audio…". */
  speech?: DocBlocksHostSpeechAPI;
  /** Workspace default theme, pre-selected for documents without their own. */
  defaultThemeId?: string;
  /** Override the default browser download behavior for host-provided save flows. */
  saveBlob?: ExportBlobSaver;
  /** Optional host adapter for displaying, picking, and saving to a native target path. */
  destinationAdapter?: ExportDestinationAdapter;
  /** Render the trigger as a direct Export button instead of the overflow menu. */
  trigger?: 'menu' | 'button';
  /** Whether to show video export in the overflow menu. */
  showVideoExport?: boolean;
  /** Self-hosted ffmpeg.wasm core. Supplying it enables Animated GIF export. */
  ffmpegWasm?: FfmpegWasmLoadConfig;
  /** Resolved host color scheme for the video export dialog. */
  colorScheme?: 'light' | 'dark';
  /** Host palette overrides for the video export dialog and progress UI. */
  videoExportPalette?: VideoExportModalProps['uiPalette'];
  /** HTTP(S) DocBlocks page used as the base of generated shared links. */
  shareBaseUrl?: string;
  /** One-time Use mode supplied by an opened shared document link. */
  initialSharedMode?: SharedDocumentMode | null;
}

/** Host-specific operations behind the shared export destination control. */
export interface ExportDestinationTarget {
  grantId: string | null;
  displayPath: string;
}

export interface ExportDestinationAdapter {
  /** Open the successful save result; display paths never authorize opening. */
  openSaved?: (target: ExportDestinationTarget) => Promise<void>;
  shareBlob?: (blob: Blob, filename: string) => Promise<'shared' | 'presented' | 'cancelled'>;
  resolveTarget: (filename: string) => Promise<ExportDestinationTarget>;
  pickTarget: (
    filename: string,
    currentTarget?: ExportDestinationTarget | null,
  ) => Promise<ExportDestinationTarget | null>;
  saveBlob: (
    blob: Blob,
    filename: string,
    target?: ExportDestinationTarget | null,
  ) => Promise<ExportDestinationTarget | null>;
  /** Open the picker from the initiating click before expensive conversion work. */
  pickBeforeSave?: boolean;
  /** Whether the export dialog should render the adapter's destination field. */
  showDestination?: boolean;
  hint?: string;
}

interface ResolvedQuickDestination {
  key: string;
  target: ExportDestinationTarget;
}

class ExportCancelledError extends Error {}

const AudioExportDialog = lazy(() =>
  import('../Speech/AudioExportDialog.js').then((module) => ({
    default: module.AudioExportDialog,
  })),
);

interface VideoExportModules {
  Modal: ComponentType<VideoExportModalProps>;
  playerScript: string;
}

const SHARED_USE_MODES: Readonly<Record<SharedDocumentMode, DisplayMode>> = Object.freeze({
  slideshow: 'slideshow',
  video: 'video',
  page: 'linear',
  document: 'page',
  narrate: 'narrate',
});

function SharedModeInitializer({ mode }: { mode: SharedDocumentMode }) {
  const appliedRef = useRef(false);
  const { setActiveView } = useEditorContext();
  const { setSelectedDisplayMode } = usePreviewSettings();

  useEffect(() => {
    if (appliedRef.current) return;
    // The preview provider clears any previous selection in its own
    // mount effect. Apply the link once that reset has run, including on
    // a warm navigation where the toolbar is already loaded.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      appliedRef.current = true;
      setSelectedDisplayMode(SHARED_USE_MODES[mode]);
      setActiveView('preview');
    });
    return () => {
      cancelled = true;
    };
  }, [mode, setActiveView, setSelectedDisplayMode]);

  return null;
}

let videoExportModulesPromise: Promise<VideoExportModules> | null = null;

function loadVideoExportModules(): Promise<VideoExportModules> {
  videoExportModulesPromise ??= Promise.all([
    import('@bendyline/squisq-video-react'),
    import('@bendyline/squisq-react/standalone-source'),
  ])
    .then(([videoModule, playerModule]) => ({
      Modal: videoModule.VideoExportModal,
      playerScript: playerModule.PLAYER_BUNDLE,
    }))
    .catch((error: unknown) => {
      // A failed chunk load is often transient; let the next attempt retry
      // instead of replaying this rejection until the app restarts.
      videoExportModulesPromise = null;
      throw error;
    });
  return videoExportModulesPromise;
}

/**
 * Turn whatever `runExport` rejected with into something a user can act on.
 * The pipeline throws real `Error`s (unreadable image, converter failure,
 * destination write refused) whose messages are already user-facing.
 */
function exportErrorMessage(caught: unknown): string {
  // Not a failure: it says what saving anyway would replace.
  if (caught instanceof PdfReplacementsError) return caught.message;
  const detail = hostErrorDetail(caught);
  return detail ? `Export failed: ${detail}` : 'Export failed. The document could not be exported.';
}

/** Build the quick-export label from saved options. */
function quickLabel(
  opts: ExportOptions,
  transformSummaries: ExportSummaryOption[],
  saveMode: 'downloads' | 'save-as' | 'destination',
  destinationPath?: string,
): string {
  const baseExt = FORMAT_EXTENSIONS[opts.format].toUpperCase().replace('.', '');
  // Recursive HTML always emits a ZIP (multi-doc tree), regardless of
  // the saved `htmlBundle` value. Applies to both plain and rendered
  // styles since both now ship recursive bundle helpers.
  const isRecursiveHtml = opts.format === 'html' && opts.includeLinkedDocs;
  const ext =
    opts.format === 'html' && (opts.htmlBundle === 'zip' || isRecursiveHtml) ? 'ZIP' : baseExt;
  const parts: string[] = [];

  if (opts.format === 'html' && opts.htmlStyle === 'rendered') {
    parts.push('rendered');
  }
  if (isRecursiveHtml) {
    parts.push('linked docs');
  }
  // Plain HTML also applies themes now (squisq's `markdownDocToPlainHtml`
  // emits theme-driven CSS), so include the theme name in the quick-
  // export label for every HTML style — not just rendered.
  if (opts.themeId !== 'standard') {
    const theme = getThemeSummaries().find((t) => t.id === opts.themeId);
    if (theme) parts.push(theme.name);
  }
  if (opts.format === 'pptx' && opts.transformStyle) {
    const transform = transformSummaries.find((t) => t.id === opts.transformStyle);
    if (transform) parts.push(transform.name);
  }

  const prefix = `Save ${ext}`;
  let label = prefix;
  if (parts.length > 0) {
    label = `${prefix} with ${parts.join(' + ')}`;
  }
  if (saveMode === 'save-as') return `${label} as...`;
  if (saveMode === 'downloads') return `${label} to Downloads`;
  return destinationPath ? `${label} to ${destinationPath}` : label;
}

export function ExportToolbarControls({
  pdfWorkerSrc,
  pdfShortcut,
  selectedFile,
  mediaContainer,
  workspaceContainer,
  mediaProvider,
  mediaEditRenders = null,
  saveBlob,
  destinationAdapter,
  trigger = 'menu',
  showVideoExport = true,
  ffmpegWasm,
  colorScheme = 'light',
  videoExportPalette,
  shareBaseUrl,
  initialSharedMode = null,
  speech,
  defaultThemeId,
}: ExportToolbarControlsProps) {
  const { markdownSource, markdownDoc, setActiveView } = useEditorContext();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pdfFirst, setPdfFirst] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [fileShare, setFileShare] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [videoModalOpen, setVideoModalOpen] = useState(false);
  const [audioDialogOpen, setAudioDialogOpen] = useState(false);
  const [videoOutputFormat, setVideoOutputFormat] = useState<'mp4' | 'gif'>('mp4');
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoLoadError, setVideoLoadError] = useState<string | null>(null);
  const [videoModules, setVideoModules] = useState<VideoExportModules | null>(null);
  const [videoDoc, setVideoDoc] = useState<VideoExportModalProps['doc'] | null>(null);
  const [transformSummaries, setTransformSummaries] = useState<ExportSummaryOption[]>([]);
  const [exporting, setExporting] = useState(false);
  // What a long export is doing, when it is more than writing the file.
  const [exportStage, setExportStage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [openAfterSave, setOpenAfterSave] = useState(loadOpenAfterExport);
  const [openError, setOpenError] = useState<string | null>(null);
  const [exportCompletion, setExportCompletion] = useState<{
    filename: string;
    target?: ExportDestinationTarget;
  } | null>(null);
  useEffect(() => setExportCompletion(null), [selectedFile]);
  const handleOpenAfterSaveChange = useCallback((checked: boolean) => {
    setOpenAfterSave(checked);
    saveOpenAfterExport(checked);
  }, []);
  // What a finished export lost (e.g. characters PDF had to replace), shown
  // once the file is saved so a degraded export never passes silently.
  const [exportNotice, setExportNotice] = useState<readonly string[] | null>(null);
  // A PDF export that stopped because its fonts would replace characters,
  // kept so the user can save it with the replacements after all.
  const [pdfReplacements, setPdfReplacements] = useState<{
    options: ExportOptions;
    quick: boolean;
    share?: boolean;
  } | null>(null);
  const [destinationTarget, setDestinationTarget] = useState<ExportDestinationTarget | null>(null);
  const [quickDestination, setQuickDestination] = useState<ResolvedQuickDestination | null>(null);
  const [quickDestinationPending, setQuickDestinationPending] = useState(false);
  const destinationRequestRef = useRef(0);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const {
    menuRef,
    triggerRef,
    handleMenuKeyDown,
    handleTriggerKeyDown,
    closeMenu: closeInlineMenu,
  } = useMenuKeyboard(menuOpen, setMenuOpen);
  // Folded into Squisq's document actions, the menu's row drills into the
  // same items; the single-button form's row opens the dialog directly.
  const openDialogRef = useRef<() => void>(() => {});
  const { folded, itemsShown, closeMenu, foldedItems } = useDocumentActionMenu(
    trigger === 'button'
      ? {
          id: 'docblocks-export',
          label: 'Export',
          icon: <ExportGlyph />,
          disabled: exporting,
          onSelect: () => openDialogRef.current(),
        }
      : { id: 'docblocks-export', label: 'Export', icon: <ShareGlyph />, submenu: true },
    trigger === 'button' ? triggerRef : menuContainerRef,
    menuOpen,
    setMenuOpen,
    closeInlineMenu,
  );

  const lastOptions = loadLastExportOptions();
  const quickDestinationKey = lastOptions ? JSON.stringify([selectedFile, lastOptions]) : null;
  const quickDestinationTarget =
    quickDestination?.key === quickDestinationKey ? quickDestination.target : null;

  /** Doc's currently-set squisq theme, read with the same key order
   *  (`squisq-theme`, then legacy `themeId` / `theme`) Squisq's exporters use. */
  const docThemeId = useMemo(
    () => readFrontmatterThemeId(markdownDoc?.frontmatter as Record<string, unknown> | undefined),
    [markdownDoc],
  );

  // The theme the editor is previewing this document in, resolved by Squisq's
  // one theme resolution point, is the theme an export starts on. Without
  // preview settings the dialog falls back to the same document-then-
  // workspace order itself.
  const previewSettings = usePreviewSettingsOptional();
  const previewThemeId = previewSettings?.activeThemeId;
  const documentThemes = previewSettings?.customThemes;

  // The slide transform the Slideshow preview applies, from the same frontmatter.
  const docTransformStyle = useMemo(
    () => frontmatterTransformId(markdownDoc?.frontmatter as Record<string, unknown> | undefined),
    [markdownDoc],
  );

  const dialogInitial = useMemo(
    () =>
      resolveExportDialogInitial(
        lastOptions,
        previewThemeId ?? docThemeId,
        defaultThemeId,
        docTransformStyle,
      ),
    [lastOptions, previewThemeId, docThemeId, defaultThemeId, docTransformStyle],
  );

  // Close menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        closeMenu(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [closeMenu, menuOpen]);

  useEffect(() => {
    if (itemsShown) return;
    setQuickDestination(null);
    setQuickDestinationPending(false);
  }, [itemsShown]);

  useEffect(() => {
    if (
      !itemsShown ||
      lastOptions?.format !== 'pptx' ||
      !lastOptions.transformStyle ||
      transformSummaries.length > 0
    ) {
      return;
    }

    let cancelled = false;
    loadTransformStyleSummaries()
      .then((nextSummaries) => {
        if (!cancelled) setTransformSummaries(nextSummaries);
      })
      .catch(() => {
        if (!cancelled) setTransformSummaries([]);
      });

    return () => {
      cancelled = true;
    };
  }, [lastOptions?.format, lastOptions?.transformStyle, itemsShown, transformSummaries.length]);

  useEffect(() => {
    if (!itemsShown || !destinationAdapter || !quickDestinationKey) return;

    const quickOptions = loadLastExportOptions();
    if (!quickOptions) return;

    let cancelled = false;
    setQuickDestination(null);
    setQuickDestinationPending(true);
    void destinationAdapter
      .resolveTarget(buildExportFilename(selectedFile, quickOptions))
      .then((target) => {
        if (!cancelled) setQuickDestination({ key: quickDestinationKey, target });
      })
      .catch(() => {
        if (!cancelled) setQuickDestination(null);
      })
      .finally(() => {
        if (!cancelled) setQuickDestinationPending(false);
      });

    return () => {
      cancelled = true;
    };
  }, [destinationAdapter, itemsShown, quickDestinationKey, selectedFile]);

  const handleToggleMenu = useCallback(() => {
    if (!menuOpen && destinationAdapter) {
      setQuickDestination(null);
      setQuickDestinationPending(true);
    }
    setMenuOpen((prev) => !prev);
  }, [destinationAdapter, menuOpen]);

  const refreshDestination = useCallback(
    async (options: ExportOptions) => {
      if (!destinationAdapter) return;

      const requestId = destinationRequestRef.current + 1;
      destinationRequestRef.current = requestId;

      try {
        const filename = buildExportFilename(selectedFile, options);
        const target = await destinationAdapter.resolveTarget(filename);
        if (destinationRequestRef.current === requestId) setDestinationTarget(target);
      } catch {
        if (destinationRequestRef.current === requestId) setDestinationTarget(null);
      }
    },
    [destinationAdapter, selectedFile],
  );

  const showPdf = useCallback(() => {
    closeMenu(true);
    setFileShare(false);
    setPdfFirst(true);
    setExportError(null);
    setDialogOpen(true);
    void refreshDestination({ ...dialogInitial, format: 'pdf' });
  }, [closeMenu, dialogInitial, refreshDestination]);
  useImperativeHandle(pdfShortcut, () => showPdf, [showPdf]);
  const handleOpenDialog = useCallback(() => {
    setPdfFirst(false);
    setFileShare(false);
    closeMenu(true);
    setExportError(null);
    setDialogOpen(true);
    void refreshDestination(dialogInitial);
  }, [closeMenu, dialogInitial, refreshDestination]);
  openDialogRef.current = handleOpenDialog;

  const handleCloseDialog = useCallback(() => {
    setDialogOpen(false);
    setExportError(null);
  }, []);

  const handleOpenShareDialog = useCallback(() => {
    closeMenu(true);
    setShareDialogOpen(true);
  }, [closeMenu]);

  const handleCloseShareDialog = useCallback(() => {
    setShareDialogOpen(false);
  }, []);

  const handleOpenVideoModal = useCallback(
    async (outputFormat: 'mp4' | 'gif') => {
      closeMenu(true);
      setVideoOutputFormat(outputFormat);
      setVideoModalOpen(true);
      setVideoLoadError(null);

      if (outputFormat === 'gif' && typeof SharedArrayBuffer === 'undefined') {
        setVideoLoading(false);
        setVideoLoadError(
          'Animated GIF export needs cross-origin isolation. If this app just finished ' +
            'installing for offline use, reload it once and try again.',
        );
        return;
      }

      setVideoLoading(true);

      try {
        const [modules, exportDoc] = await Promise.all([
          videoModules ?? loadVideoExportModules(),
          // The same projection the Video preview plays, so the MP4 matches it.
          buildVideoExportDoc(markdownSource, {
            fileName: selectedFile,
            workspaceContainer,
            mediaProvider,
          }),
        ]);
        setVideoModules(modules);
        setVideoDoc(exportDoc);
      } catch (caught) {
        // An invalid presentation (stale narration, a pinned slide time) is
        // something the person can fix, so say what it is.
        setVideoLoadError(
          caught instanceof PresentationInvalidError
            ? `Video export is unavailable. ${caught.message}`
            : 'Video export could not be loaded.',
        );
      } finally {
        setVideoLoading(false);
      }
    },
    [closeMenu, markdownSource, mediaProvider, selectedFile, videoModules, workspaceContainer],
  );

  const handleCloseVideoModal = useCallback(() => {
    setVideoModalOpen(false);
    setVideoDoc(null);
    setVideoLoadError(null);
    setOpenError(null);
  }, []);

  const handleOptionsChange = useCallback(
    (options: ExportOptions) => {
      void refreshDestination(options);
    },
    [refreshDestination],
  );

  const handlePickDestination = useCallback(
    async (options: ExportOptions) => {
      if (!destinationAdapter) return;
      try {
        const filename = buildExportFilename(selectedFile, options);
        const pickedTarget = await destinationAdapter.pickTarget(filename, destinationTarget);
        if (pickedTarget === null) return;
        setDestinationTarget(pickedTarget);
        setQuickDestination(null);
      } catch {
        // Native hosts surface picker failures through their own UI channel.
      }
    },
    [destinationAdapter, destinationTarget, selectedFile],
  );

  const saveToDestination = useCallback(
    async (blob: Blob, filename: string, target: ExportDestinationTarget | null) => {
      if (!destinationAdapter) return;
      const savedTarget = await destinationAdapter.saveBlob(blob, filename, target);
      if (!savedTarget) throw new ExportCancelledError();
      setDestinationTarget(savedTarget);
      return savedTarget;
    },
    [destinationAdapter],
  );

  const openSaved = useCallback(
    async (target: ExportDestinationTarget, requested = false) => {
      if ((!requested && !openAfterSave) || !destinationAdapter?.openSaved) return;
      try {
        await destinationAdapter.openSaved(target);
      } catch (caught: unknown) {
        const detail = hostErrorDetail(caught);
        setOpenError(`The file was saved, but it couldn't be opened.${detail ? ` ${detail}` : ''}`);
      }
    },
    [destinationAdapter, openAfterSave],
  );

  // A plain Web page cannot apply a clip's edits as it plays, so that export
  // has the document's render manager bake each edited clip into a file first.
  const converterOverrides = useMemo<ExportConverterOverrides | undefined>(() => {
    if (!mediaEditRenders) return undefined;
    return {
      bakeMedia: async (markdown, { reference }) => {
        const { bakeMarkdownMedia } = await import('@bendyline/squisq-editor-react');
        try {
          return await bakeMarkdownMedia(markdown, mediaEditRenders, {
            reference,
            onProgress: (fraction, clip) => {
              if (clip.count === 0) return;
              setExportStage(`Applying clip edits… ${Math.round(fraction * 100)}%`);
            },
          });
        } finally {
          setExportStage(null);
        }
      },
    };
  }, [mediaEditRenders]);

  const previewPdf = useCallback(
    async (options: ExportOptions) => {
      const { runExport } = await loadRunExportModule();
      let result: Blob | undefined;
      await runExport(
        markdownSource,
        selectedFile,
        { ...options, format: 'pdf' },
        mediaContainer,
        (blob) => {
          result = blob;
        },
        converterOverrides,
      );
      if (!result) throw new Error('No preview');
      return result;
    },
    [markdownSource, selectedFile, mediaContainer, converterOverrides],
  );
  const handleExport = useCallback(
    async (opts: ExportOptions, allowPdfReplacements = false, share = fileShare) => {
      setExporting(true);
      setExportError(null);
      setPdfReplacements(null);
      setOpenError(null);
      setExportNotice(null);
      setExportCompletion(null);
      try {
        let exportTarget = destinationTarget;
        if (!share && destinationAdapter?.pickBeforeSave) {
          const filename = buildExportFilename(selectedFile, opts);
          exportTarget = await destinationAdapter.pickTarget(filename, destinationTarget);
          if (!exportTarget) return;
          setDestinationTarget(exportTarget);
        }
        const { runExport } = await loadRunExportModule();
        let savedTarget: ExportDestinationTarget | undefined;
        const result = await runExport(
          markdownSource,
          selectedFile,
          opts,
          mediaContainer,
          share && destinationAdapter?.shareBlob
            ? async (blob, filename) => {
                const outcome = await destinationAdapter.shareBlob!(blob, filename);
                if (outcome === 'cancelled') throw new ExportCancelledError();
              }
            : destinationAdapter
              ? async (blob, filename) => {
                  savedTarget = await saveToDestination(blob, filename, exportTarget);
                }
              : saveBlob,
          converterOverrides,
          { allowPdfReplacements },
        );
        // Only a completed export dismisses the dialog. Closing in a
        // `finally` used to make a failure look exactly like a success.
        setDialogOpen(false);
        if (!share) {
          setExportCompletion({
            filename: buildExportFilename(selectedFile, opts),
            target: savedTarget,
          });
        }
        if (result.warnings.length > 0) setExportNotice(result.warnings);
        if (savedTarget) await openSaved(savedTarget);
      } catch (caught: unknown) {
        if (caught instanceof PdfReplacementsError) {
          setPdfReplacements({ options: opts, quick: false, share });
        }
        if (!(caught instanceof ExportCancelledError)) setExportError(exportErrorMessage(caught));
      } finally {
        setExporting(false);
      }
    },
    [
      fileShare,
      markdownSource,
      selectedFile,
      mediaContainer,
      destinationAdapter,
      destinationTarget,
      saveToDestination,
      saveBlob,
      openSaved,
      converterOverrides,
    ],
  );

  const handleQuickExport = useCallback(
    async (allowPdfReplacements = false) => {
      if (!lastOptions) return;
      closeMenu(true);
      setExporting(true);
      setExportError(null);
      setPdfReplacements(null);
      setOpenError(null);
      setExportNotice(null);
      setExportCompletion(null);
      try {
        saveExportOptions(lastOptions);
        let quickTarget: ExportDestinationTarget | null = null;
        if (destinationAdapter) {
          if (destinationAdapter.pickBeforeSave) {
            const filename = buildExportFilename(selectedFile, lastOptions);
            quickTarget = await destinationAdapter.pickTarget(filename, quickDestinationTarget);
            if (!quickTarget) return;
          } else {
            if (!quickDestinationTarget) return;
            quickTarget = quickDestinationTarget;
          }
        }
        const { runExport } = await loadRunExportModule();
        let savedTarget: ExportDestinationTarget | undefined;
        const result = await runExport(
          markdownSource,
          selectedFile,
          lastOptions,
          mediaContainer,
          destinationAdapter
            ? async (blob, filename) => {
                savedTarget = await saveToDestination(blob, filename, quickTarget);
              }
            : saveBlob,
          converterOverrides,
          { allowPdfReplacements },
        );
        setExportCompletion({
          filename: buildExportFilename(selectedFile, lastOptions),
          target: savedTarget,
        });
        if (result.warnings.length > 0) setExportNotice(result.warnings);
        if (savedTarget) await openSaved(savedTarget);
      } catch (caught: unknown) {
        // No dialog is open on this path, so the failure gets its own —
        // same shape as the video-export load failure below.
        if (caught instanceof PdfReplacementsError) {
          setPdfReplacements({ options: lastOptions, quick: true });
        }
        if (!(caught instanceof ExportCancelledError)) setExportError(exportErrorMessage(caught));
      } finally {
        setExporting(false);
      }
    },
    [
      closeMenu,
      converterOverrides,
      destinationAdapter,
      lastOptions,
      markdownSource,
      mediaContainer,
      saveBlob,
      saveToDestination,
      selectedFile,
      quickDestinationTarget,
      openSaved,
    ],
  );

  const handleDismissExportError = useCallback(() => {
    setExportError(null);
    setPdfReplacements(null);
  }, []);

  const handleSaveWithReplacements = useCallback(() => {
    if (!pdfReplacements) return;
    if (pdfReplacements.quick) void handleQuickExport(true);
    else void handleExport(pdfReplacements.options, true, pdfReplacements.share);
  }, [handleExport, handleQuickExport, pdfReplacements]);

  const handleDismissExportNotice = useCallback(() => {
    setExportNotice(null);
  }, []);

  // Finished video takes the same fresh-pick host flow as rendered images.
  const videoSaveOutput = useMemo(
    () =>
      destinationAdapter
        ? createImageSaveOutput({
            ...destinationAdapter,
            saveBlob: async (blob, filename, target) => {
              setOpenError(null);
              const saved = await destinationAdapter.saveBlob(blob, filename, target);
              if (saved) await openSaved(saved);
              return saved;
            },
          })
        : undefined,
    [destinationAdapter, openSaved],
  );

  const videoFileBaseName = useMemo(
    () => videoExportFileBaseName(markdownDoc, selectedFile),
    [markdownDoc, selectedFile],
  );

  const LoadedVideoExportModal = videoModules?.Modal;
  const showAnimatedGifExport =
    showVideoExport && typeof ffmpegWasm?.coreURL === 'string' && ffmpegWasm.coreURL.length > 0;
  const quickSaveMode = destinationAdapter
    ? destinationAdapter.pickBeforeSave
      ? 'save-as'
      : 'destination'
    : 'downloads';

  // The same items fill the control's own dropdown and, when Squisq has
  // folded the document actions, its row's submenu there.
  const menuItems = (
    <>
      {lastOptions && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="db-toolbar-menu-item"
          onClick={() => void handleQuickExport()}
          disabled={exporting || (Boolean(destinationAdapter) && !quickDestinationTarget)}
          title={
            quickDestinationTarget
              ? quickLabel(
                  lastOptions,
                  transformSummaries,
                  quickSaveMode,
                  destinationAdapter?.pickBeforeSave
                    ? undefined
                    : quickDestinationTarget.displayPath,
                )
              : undefined
          }
        >
          {quickDestinationTarget
            ? quickLabel(
                lastOptions,
                transformSummaries,
                quickSaveMode,
                destinationAdapter?.pickBeforeSave ? undefined : quickDestinationTarget.displayPath,
              )
            : quickLabel(lastOptions, transformSummaries, quickSaveMode) +
              (destinationAdapter
                ? quickDestinationPending
                  ? ' (finding destination...)'
                  : ' (destination unavailable)'
                : '')}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="db-toolbar-menu-item"
        onClick={handleOpenDialog}
      >
        Export document...
      </button>
      {pdfWorkerSrc && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="db-toolbar-menu-item"
          onClick={showPdf}
        >
          Preview PDF
        </button>
      )}
      {destinationAdapter?.shareBlob && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="db-toolbar-menu-item"
          onClick={() => {
            setPdfFirst(false);
            setFileShare(true);
            closeMenu(true);
            setExportError(null);
            setDialogOpen(true);
          }}
        >
          Share file...
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="db-toolbar-menu-item"
        onClick={handleOpenShareDialog}
      >
        Share link with content embedded...
      </button>
      {showVideoExport && (
        <>
          <div className="db-toolbar-menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="db-toolbar-menu-item"
            onClick={() => void handleOpenVideoModal('mp4')}
          >
            Export video...
          </button>
          {speech && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="db-toolbar-menu-item"
              onClick={() => {
                closeMenu(true);
                setAudioDialogOpen(true);
              }}
            >
              Export audio...
            </button>
          )}
          {showAnimatedGifExport && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="db-toolbar-menu-item"
              onClick={() => void handleOpenVideoModal('gif')}
            >
              Export animated gif...
            </button>
          )}
        </>
      )}
    </>
  );

  return (
    <>
      {initialSharedMode && <SharedModeInitializer mode={initialSharedMode} />}
      {trigger === 'button' ? (
        <button
          ref={triggerRef}
          type="button"
          className={`squisq-toolbar-button db-toolbar-export-trigger${folded ? ' squisq-toolbar-button--overflowed' : ''}`}
          onClick={handleOpenDialog}
          disabled={exporting}
          aria-label="Export document"
          data-tooltip={exporting ? (exportStage ?? 'Exporting...') : 'Export document'}
        >
          <ExportGlyph />
        </button>
      ) : (
        <div className="db-toolbar-menu db-export-toolbar" ref={menuContainerRef}>
          {!folded && (
            <button
              ref={triggerRef}
              type="button"
              className="db-toolbar-menu-trigger"
              onClick={handleToggleMenu}
              onKeyDown={handleTriggerKeyDown}
              aria-label="Export and share"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="Export and share"
            >
              <ShareGlyph />
              <span className="db-toolbar-menu-trigger-label">Export</span>
            </button>
          )}

          {menuOpen && (
            <div
              ref={menuRef}
              className="db-toolbar-menu-dropdown db-export-toolbar-menu-dropdown"
              role="menu"
              aria-label="Export and share"
              onKeyDown={handleMenuKeyDown}
            >
              {menuItems}
            </div>
          )}
          {foldedItems(menuItems, 'db-export-toolbar-menu-dropdown')}
        </div>
      )}

      {audioDialogOpen && (
        <Suspense fallback={null}>
          <AudioExportDialog
            speech={speech}
            selectedFile={selectedFile}
            workspaceContainer={workspaceContainer ?? null}
            onSave={async (blob, filename) => {
              try {
                if (destinationAdapter) {
                  // Resolve the remembered destination for this audio file's
                  // own name and extension, not the last document format's;
                  // only a file with no remembered destination asks where.
                  const target = await destinationAdapter.resolveTarget(filename).catch(() => null);
                  await saveToDestination(blob, filename, target);
                } else if (saveBlob) {
                  await saveBlob(blob, filename);
                }
                return true;
              } catch (caught) {
                if (caught instanceof ExportCancelledError) return false;
                throw caught;
              }
            }}
            onClose={() => setAudioDialogOpen(false)}
          />
        </Suspense>
      )}

      {dialogOpen && (
        <Suspense fallback={null}>
          <ExportDialog
            initial={pdfFirst ? { ...dialogInitial, format: 'pdf' } : dialogInitial}
            previewInitially={pdfFirst}
            outputName={(opts) => buildExportFilename(selectedFile, opts)}
            documentHeading={exportHeading(markdownSource)}
            pdfPreview={pdfWorkerSrc ? { worker: pdfWorkerSrc, generate: previewPdf } : undefined}
            documentThemes={documentThemes}
            exporting={exporting}
            exportingLabel={exportStage}
            error={exportError}
            errorAction={
              pdfReplacements
                ? {
                    label: pdfReplacements.share
                      ? 'Share PDF with replacements'
                      : 'Save PDF with replacements',
                    onClick: handleSaveWithReplacements,
                  }
                : null
            }
            openAfterSave={
              !fileShare && destinationAdapter?.openSaved
                ? { checked: openAfterSave, onChange: handleOpenAfterSaveChange }
                : undefined
            }
            destination={
              !fileShare && destinationAdapter && destinationAdapter.showDestination !== false
                ? {
                    value: destinationTarget?.displayPath ?? '',
                    onPick: handlePickDestination,
                    hint: destinationAdapter.hint,
                  }
                : undefined
            }
            openView={
              previewSettings
                ? (mode) => {
                    handleCloseDialog();
                    previewSettings.setSelectedDisplayMode(mode);
                    setActiveView('preview');
                  }
                : undefined
            }
            onExport={handleExport}
            onSharePdf={
              !fileShare && destinationAdapter?.shareBlob
                ? (opts) => void handleExport(opts, false, true)
                : undefined
            }
            onOptionsChange={destinationAdapter ? handleOptionsChange : undefined}
            actionLabel={(options) => {
              const extension =
                options.format === 'html' &&
                (options.includeLinkedDocs || options.htmlBundle === 'zip')
                  ? 'ZIP'
                  : FORMAT_EXTENSIONS[options.format].slice(1);
              if (fileShare) return `Share ${extension.toUpperCase()}`;
              if (destinationAdapter && !destinationAdapter.pickBeforeSave) {
                return `Save ${extension.toUpperCase()}`;
              }
              return saveActionLabel(
                extension,
                destinationAdapter?.pickBeforeSave ? 'save-as' : browserSaveMode(),
              );
            }}
            onClose={handleCloseDialog}
          />
        </Suspense>
      )}

      {/* Quick export fails with no dialog open — give the failure its own,
          mirroring the video-export load-failure surface below. */}
      {exportError && !dialogOpen && (
        <Dialog
          title="Export Document"
          onClose={handleDismissExportError}
          footer={
            <>
              {pdfReplacements && (
                <button
                  type="button"
                  className="db-export-btn db-export-btn--secondary"
                  onClick={handleSaveWithReplacements}
                  disabled={exporting}
                >
                  Save PDF with replacements
                </button>
              )}
              <button
                type="button"
                className="db-export-btn db-export-btn--secondary"
                onClick={handleDismissExportError}
              >
                Close
              </button>
            </>
          }
        >
          <p className="db-export-error" role="alert">
            {exportError}
          </p>
        </Dialog>
      )}

      {openError && !videoModalOpen && (
        <Dialog title="Open saved export" onClose={() => setOpenError(null)}>
          <p role="alert">{openError}</p>
        </Dialog>
      )}

      {exportCompletion &&
        !dialogOpen &&
        !exportError &&
        !openError &&
        !exportNotice &&
        createPortal(
          <aside className="db-export-completion" aria-label="Export result">
            <p role="status">
              {exportCompletion.target
                ? `Saved ${exportCompletion.target.displayPath}`
                : !destinationAdapter && !saveBlob
                  ? `Sent ${exportCompletion.filename} to your browser’s downloads.`
                  : `Exported ${exportCompletion.filename}`}
            </p>
            <div className="db-export-completion-actions">
              {exportCompletion.target && destinationAdapter?.openSaved && (
                <button
                  type="button"
                  className="db-export-btn db-export-btn--primary"
                  onClick={() => void openSaved(exportCompletion.target!, true)}
                >
                  Open exported file
                </button>
              )}
              <button
                type="button"
                className="db-export-btn db-export-btn--secondary"
                onClick={() => setExportCompletion(null)}
              >
                Dismiss
              </button>
            </div>
          </aside>,
          document.body,
        )}

      {/* The file was saved, but not everything made it in. */}
      {exportNotice && !dialogOpen && !exportError && !openError && (
        <Dialog
          title="Export Document"
          onClose={handleDismissExportNotice}
          footer={
            <button
              type="button"
              className="db-export-btn db-export-btn--secondary"
              onClick={handleDismissExportNotice}
            >
              Close
            </button>
          }
        >
          <div role="status">
            <p>The file was saved, but not everything in the document could be included.</p>
            {exportNotice.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
            <p>Export to Word, HTML or EPUB to keep every character.</p>
          </div>
        </Dialog>
      )}

      {shareDialogOpen && (
        <Suspense fallback={null}>
          <ShareDialog
            markdown={markdownSource}
            selectedFile={selectedFile}
            baseUrl={
              shareBaseUrl ??
              (typeof window === 'undefined'
                ? 'https://bendyline.github.io/docblocks/'
                : window.location.href)
            }
            onClose={handleCloseShareDialog}
          />
        </Suspense>
      )}

      {videoModalOpen && (videoLoading || videoLoadError) && (
        <Dialog
          title={videoOutputFormat === 'gif' ? 'Export Animated GIF' : 'Export Video'}
          onClose={handleCloseVideoModal}
        >
          <p className="db-export-hint" role={videoLoadError ? 'alert' : undefined}>
            {videoLoadError ?? 'Loading...'}
          </p>
        </Dialog>
      )}

      {videoModalOpen &&
        videoModules &&
        LoadedVideoExportModal &&
        videoDoc &&
        !videoLoading &&
        !videoLoadError && (
          <LoadedVideoExportModal
            doc={videoDoc}
            playerScript={videoModules.playerScript}
            {...(mediaProvider ? { mediaProvider } : {})}
            mediaEditRenders={mediaEditRenders}
            colorScheme={colorScheme}
            uiPalette={videoExportPalette}
            fileBaseName={videoFileBaseName}
            saveOptions={
              destinationAdapter?.openSaved ? (
                <>
                  <OpenAfterSaveCheckbox
                    checked={openAfterSave}
                    onChange={handleOpenAfterSaveChange}
                  />
                  {openError && <p role="alert">{openError}</p>}
                </>
              ) : undefined
            }
            defaultConfig={{
              audioPolicy: 'best-effort',
              ...(ffmpegWasm ? { ffmpegWasm } : {}),
              outputFormat: videoOutputFormat,
            }}
            {...(videoSaveOutput
              ? {
                  saveOutput: videoSaveOutput,
                  saveActionLabel: (format: 'mp4' | 'gif') => saveActionLabel(format, 'save-as'),
                }
              : {})}
            onClose={handleCloseVideoModal}
          />
        )}
    </>
  );
}

function ExportGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 1.75h4.25L12 5v7.25a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 3 12.25v-9a1.5 1.5 0 0 1 1.5-1.5z" />
      <path d="M8.75 1.75V5h3.25" />
      <path d="M6 8.75h4.5" />
      <path d="M8.75 7 10.5 8.75 8.75 10.5" />
    </svg>
  );
}

function ShareGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 10.5V1.75" />
      <path d="M5.25 4.5 8 1.75l2.75 2.75" />
      <path d="M4.25 6.75h-1a1.5 1.5 0 0 0-1.5 1.5v4.5a1.5 1.5 0 0 0 1.5 1.5h9.5a1.5 1.5 0 0 0 1.5-1.5v-4.5a1.5 1.5 0 0 0-1.5-1.5h-1" />
    </svg>
  );
}
