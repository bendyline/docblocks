/**
 * Auto-create presentation video: one dialog that runs Illustrate, slide
 * summaries, narration and video export on the open document
 * (`auto-video-pipeline.ts`), then plays the result and saves it as MP4.
 *
 * It asks only for a theme and a voice. Every step writes into the document
 * as the tool would on its own, as one undo step each, so the person can see,
 * keep or undo any of it afterwards. Stopping keeps what finished, and a
 * failed or stopped run continues from the step it ended in.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ThemePicker,
  useEditorContext,
  usePreviewSettingsOptional,
  validateMermaidSource,
} from '@bendyline/squisq-editor-react';
import {
  useVideoExport,
  type UseVideoExportOptions,
  type VideoExportConfig,
} from '@bendyline/squisq-video-react';
import type { FfmpegWasmLoadConfig } from '@bendyline/squisq-video';
import type { MediaEditRenderManager } from '@bendyline/squisq-video-react/media-edit';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { readPresentationHints } from '@bendyline/squisq/transform';
import type { Doc } from '@bendyline/squisq/schemas';
import type {
  DocBlocksHostAiAPI,
  DocBlocksHostSpeechAPI,
  SpeechVoiceInfo,
} from '@bendyline/docblocks/host';

import { Dialog } from '../components/Dialog.js';
import { AiReportButton } from '../Ai/AiOutputReport.js';
import { useAiStatus } from '../Ai/ai-status.js';
import { videoExportFileBaseName } from '../Export/video-export-doc.js';
import { useScreenWakeLock } from '../hooks/screen-wake-lock.js';
import { readDocumentNarration, type DocumentNarration } from '../Speech/generate-narration.js';
import {
  AUTO_VIDEO_MIN_VISUALS,
  AUTO_VIDEO_STEPS,
  AUTO_VIDEO_STEP_LABELS,
  runAutoVideo,
  type AutoVideoEvent,
  type AutoVideoResult,
  type AutoVideoStep,
  type AutoVideoStepReport,
} from './auto-video-pipeline.js';
import { clockTime, drawFramePreview, PREVIEW_EVERY_N_FRAMES } from './render-preview.js';

/** The video's frame rate, which also turns a frame count into its length. */
const VIDEO_FPS = 30;

export interface AutoVideoDialogProps {
  ai: DocBlocksHostAiAPI;
  speech: DocBlocksHostSpeechAPI;
  /** Saves the finished video where the person picks; without one the browser downloads it. */
  saveVideo?: (blob: Blob, filename: string) => Promise<boolean | void>;
  /** Processed audio for clips with media edits, as Export video mixes it. */
  mediaEditRenders?: MediaEditRenderManager | null;
  ffmpegWasm?: FfmpegWasmLoadConfig;
  onClose: () => void;
}

type Phase = 'setup' | 'running' | 'rendering' | 'done' | 'failed' | 'stopped';

interface StepState {
  readonly status: 'pending' | 'running' | AutoVideoStepReport['status'];
  readonly detail: string;
  readonly done: number | null;
  readonly total: number | null;
  readonly warning?: string;
}

const PENDING: StepState = { status: 'pending', detail: '', done: null, total: null };

function initialSteps(): Record<AutoVideoStep, StepState> {
  return { illustrate: PENDING, summarize: PENDING, narrate: PENDING, video: PENDING };
}

/** The voices a person can narrate with now: those of an installed narration model. */
async function installedVoices(speech: DocBlocksHostSpeechAPI): Promise<SpeechVoiceInfo[]> {
  const catalog = await speech.catalog();
  if (!catalog.ok) return [];
  const installed = new Set(
    catalog.value.models
      .filter((model) => model.kind === 'tts' && model.installed && !model.updateRequired)
      .map((model) => model.id),
  );
  return catalog.value.voices.filter((voice) => installed.has(voice.modelId));
}

/** What will happen to the document's narration, said before the run starts. */
function narrationPlan(narration: DocumentNarration | null, voice: SpeechVoiceInfo | undefined) {
  const name = voice?.label ?? 'your narration voice';
  if (!narration) return `Narrate the whole document with ${name}.`;
  if (narration.fits && narration.recorded)
    return `Keep your recorded narration while it matches the text. If pictures change what is read aloud, narrate it again with ${name}.`;
  if (narration.fits && voice && narration.voice === voice.id)
    return `Keep the narration made earlier with ${name}, unless pictures change what is read aloud.`;
  return `Replace the document’s narration with a new one in ${name}. The old audio file stays in the document’s folder.`;
}

/** The AI-worded slides the document now holds, for the Report output control. */
function aiSlidesText(source: string): string {
  const hints = readPresentationHints(markdownToDoc(parseMarkdown(source))).hints;
  return hints.blocks
    .flatMap((block) => block.slides ?? [])
    .filter((slide) => slide.origin === 'ai')
    .map((slide) =>
      [slide.headline ?? '', ...(slide.points ?? []).map((point) => `- ${point}`)]
        .join('\n')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');
}

export function AutoVideoDialog({
  ai,
  speech,
  saveVideo,
  mediaEditRenders = null,
  ffmpegWasm,
  onClose,
}: AutoVideoDialogProps) {
  const {
    markdownSource,
    replaceAll,
    mediaProvider,
    workspaceContainer,
    bumpMediaRevision,
    fileName,
  } = useEditorContext();
  const preview = usePreviewSettingsOptional();
  const status = useAiStatus(ai);
  const model = status?.kind === 'ready' ? status.model : null;
  const contextWindow = model?.contextWindow ?? null;
  const visuals = model?.docbench?.families.visuals;
  const picturesSkipped = visuals !== undefined && visuals < AUTO_VIDEO_MIN_VISUALS;

  // The document the run edits: read as it is now, written as one undo step.
  const sourceRef = useRef(markdownSource);
  sourceRef.current = markdownSource;
  const document = useMemo(
    () => ({
      read: () => sourceRef.current,
      write: (next: string) => {
        sourceRef.current = next;
        replaceAll(next);
      },
    }),
    [replaceAll],
  );

  const startingTheme = preview?.activeThemeId ?? 'standard';
  const [themeId, setThemeId] = useState(startingTheme);
  const [voices, setVoices] = useState<SpeechVoiceInfo[] | null>(null);
  const [voiceId, setVoiceId] = useState<string>('');
  const [narration, setNarration] = useState<DocumentNarration | null>(null);
  const [phase, setPhase] = useState<Phase>('setup');
  const [steps, setSteps] = useState(initialSteps);
  const [result, setResult] = useState<AutoVideoResult | null>(null);
  const [reports, setReports] = useState<Partial<Record<AutoVideoStep, AutoVideoStepReport>>>({});
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const runRef = useRef<AbortController | null>(null);
  // While the video renders, each captured frame is copied into a preview
  // where the finished video will play. Drawn and labelled straight into the
  // DOM: a React render per frame would only slow the capture down.
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewTimeRef = useRef<HTMLSpanElement>(null);
  const previewShownRef = useRef(false);
  const [previewShown, setPreviewShown] = useState(false);
  const exportOptions = useMemo<UseVideoExportOptions>(
    () => ({
      previewEveryNFrames: PREVIEW_EVERY_N_FRAMES,
      onFramePreview: ({ source, time, totalFrames }) => {
        const canvas = previewCanvasRef.current;
        if (!canvas || !drawFramePreview(canvas, source)) return;
        const label = previewTimeRef.current;
        if (label)
          label.textContent = `${clockTime(time)} of ${clockTime(totalFrames / VIDEO_FPS)}`;
        if (!previewShownRef.current) {
          previewShownRef.current = true;
          setPreviewShown(true);
        }
      },
    }),
    [],
  );
  const exportHook = useVideoExport(exportOptions);
  const { startExport, cancel: cancelExport, reset: resetExport } = exportHook;
  useScreenWakeLock(phase === 'running' || phase === 'rendering');

  useEffect(() => {
    let live = true;
    void Promise.all([installedVoices(speech), speech.getPreferences()])
      .then(([available, preferences]) => {
        if (!live) return;
        setVoices(available);
        const preferred = available.find((voice) => voice.id === preferences.voice);
        setVoiceId((preferred ?? available[0])?.id ?? '');
      })
      .catch(() => {
        if (live) setVoices([]);
      });
    return () => {
      live = false;
    };
  }, [speech]);

  useEffect(() => {
    if (!workspaceContainer) return;
    let live = true;
    void readDocumentNarration(sourceRef.current, workspaceContainer)
      .catch(() => null)
      .then((found) => {
        if (live) setNarration(found);
      });
    return () => {
      live = false;
    };
  }, [workspaceContainer]);

  // Closing the dialog stops the run; what finished stays in the document.
  useEffect(
    () => () => {
      runRef.current?.abort();
    },
    [],
  );

  const voice = voices?.find((item) => item.id === voiceId);
  const canSave = Boolean(mediaProvider && workspaceContainer);
  const ready = status?.kind === 'ready' && model !== null;
  const canStart = ready && canSave && voices !== null && voices.length > 0;

  const render = useCallback(
    async (doc: Doc, signal: AbortSignal) => {
      setPhase('rendering');
      previewShownRef.current = false;
      setPreviewShown(false);
      if (mediaEditRenders) {
        try {
          await mediaEditRenders.whenReady(doc, signal);
        } catch {
          return;
        }
      }
      if (signal.aborted) return;
      const config: VideoExportConfig = {
        outputFormat: 'mp4',
        quality: 'normal',
        fps: VIDEO_FPS,
        orientation: 'landscape',
        captionMode: 'off',
        animationsEnabled: true,
        // A host that cannot encode AAC (Chromium on Linux) still gets the
        // video; the video step then says why it has no sound.
        audioPolicy: 'best-effort',
        ...(mediaProvider ? { mediaProvider } : {}),
        ...(mediaEditRenders ? { processedAudio: mediaEditRenders.processedAudio } : {}),
        ...(ffmpegWasm ? { ffmpegWasm } : {}),
      };
      await startExport(doc, config);
    },
    [ffmpegWasm, mediaEditRenders, mediaProvider, startExport],
  );

  const run = useCallback(
    async (from?: AutoVideoStep) => {
      if (runRef.current) return;
      const controller = new AbortController();
      runRef.current = controller;
      setPhase('running');
      setSaveState('idle');
      setSaveError(null);
      resetExport();
      setSteps((current) => {
        const next = { ...current };
        const first = AUTO_VIDEO_STEPS.indexOf(from ?? 'illustrate');
        AUTO_VIDEO_STEPS.forEach((step, index) => {
          if (index >= first) next[step] = PENDING;
        });
        return next;
      });
      const onEvent = (event: AutoVideoEvent) => {
        if (controller.signal.aborted && event.type !== 'finish') return;
        if (event.type === 'start')
          setSteps((current) => ({ ...current, [event.step]: { ...PENDING, status: 'running' } }));
        else if (event.type === 'progress')
          setSteps((current) => ({
            ...current,
            [event.step]: {
              status: 'running',
              detail: event.detail,
              done: event.done,
              total: event.total,
            },
          }));
        else {
          const { report } = event;
          setReports((current) => ({ ...current, [report.step]: report }));
          setSteps((current) => ({
            ...current,
            [report.step]: {
              status: report.status,
              detail: report.summary,
              done: null,
              total: null,
              ...(report.warning ? { warning: report.warning } : {}),
            },
          }));
        }
      };
      const outcome = await runAutoVideo(
        {
          ai,
          contextWindow,
          visualsScore: visuals ?? null,
          validateMermaid: validateMermaidSource,
          images: ai.images ?? null,
          ...(speech.synthesize ? { synthesize: speech.synthesize.bind(speech) } : {}),
          document,
          mediaProvider,
          container: workspaceContainer,
          bumpMediaRevision,
          fileName: fileName ?? null,
        },
        {
          ...(from ? { from } : {}),
          // A theme is set once, at the start; the document keeps its own unless changed.
          themeId: !from && themeId !== startingTheme ? themeId : null,
          voice: voiceId || null,
          signal: controller.signal,
          onEvent,
        },
      );
      setResult(outcome);
      if (outcome.status !== 'done' || !outcome.videoDoc) {
        runRef.current = null;
        setPhase(outcome.status === 'stopped' || controller.signal.aborted ? 'stopped' : 'failed');
        return;
      }
      await render(outcome.videoDoc, controller.signal);
      if (runRef.current === controller) runRef.current = null;
    },
    [
      ai,
      bumpMediaRevision,
      contextWindow,
      document,
      resetExport,
      fileName,
      mediaProvider,
      render,
      speech,
      startingTheme,
      themeId,
      visuals,
      voiceId,
      workspaceContainer,
    ],
  );

  // The render's own state decides when the video is ready or failed.
  useEffect(() => {
    if (phase !== 'rendering') return;
    if (exportHook.state === 'complete') setPhase('done');
    if (exportHook.state === 'error') setPhase('failed');
  }, [exportHook.state, phase]);

  const stop = useCallback(() => {
    runRef.current?.abort();
    runRef.current = null;
    if (phase === 'rendering') {
      cancelExport();
      setPhase('stopped');
    }
  }, [cancelExport, phase]);

  const close = () => {
    stop();
    onClose();
  };

  const save = useCallback(async () => {
    const blob = exportHook.outputBlob;
    if (!blob) return;
    const base = videoExportFileBaseName(parseMarkdown(sourceRef.current), fileName ?? null);
    const filename = `${base ?? 'Presentation'}.mp4`;
    setSaveError(null);
    if (!saveVideo) {
      const link = window.document.createElement('a');
      link.href = exportHook.downloadUrl ?? URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      setSaveState('saved');
      return;
    }
    setSaveState('saving');
    try {
      const saved = await saveVideo(blob, filename);
      setSaveState(saved === false ? 'idle' : 'saved');
    } catch (caught: unknown) {
      setSaveState('error');
      setSaveError(caught instanceof Error ? caught.message : 'The video could not be saved.');
    }
  }, [exportHook.downloadUrl, exportHook.outputBlob, fileName, saveVideo]);

  const busy = phase === 'running' || phase === 'rendering';
  const resumeFrom =
    phase === 'failed' && exportHook.state === 'error' ? 'video' : (result?.resumeFrom ?? null);

  const footer = (() => {
    switch (phase) {
      case 'setup':
        return (
          <>
            <button type="button" className="db-git-secondary-btn" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="db-git-primary-btn"
              disabled={!canStart}
              onClick={() => void run()}
            >
              Create video
            </button>
          </>
        );
      case 'running':
      case 'rendering':
        return (
          <button type="button" className="db-git-secondary-btn" onClick={stop}>
            Stop
          </button>
        );
      case 'done':
        return (
          <>
            <button type="button" className="db-git-secondary-btn" onClick={onClose}>
              Done
            </button>
            <button
              type="button"
              className="db-git-primary-btn"
              disabled={saveState === 'saving'}
              onClick={() => void save()}
            >
              {saveState === 'saving' ? 'Saving…' : 'Save as MP4…'}
            </button>
          </>
        );
      case 'failed':
      case 'stopped':
        return (
          <>
            <button type="button" className="db-git-secondary-btn" onClick={onClose}>
              Close
            </button>
            {resumeFrom && (
              <button
                type="button"
                className="db-git-primary-btn"
                onClick={() => void run(resumeFrom)}
              >
                {phase === 'failed' ? 'Try again' : 'Continue'}
              </button>
            )}
          </>
        );
    }
  })();

  return (
    <Dialog
      title="Auto-create presentation video"
      size="wide"
      onClose={close}
      closeOnBackdrop={!busy}
      className="db-auto-video-dialog"
      footer={footer}
    >
      {phase === 'setup' ? (
        <div className="db-auto-video-setup">
          <p className="db-auto-video-intro">
            DocBlocks adds pictures, summarizes each section on slides, narrates the document and
            makes a video of it. Each step changes the document as the tool would on its own, and
            each can be undone.
          </p>
          <div className="db-auto-video-field">
            <span className="db-auto-video-label">Theme</span>
            <ThemePicker
              value={themeId}
              onChange={(id) => setThemeId(id || startingTheme)}
              variant="full"
              ariaLabel="Theme"
            />
          </div>
          <label className="db-auto-video-field">
            <span className="db-auto-video-label">Voice</span>
            <select
              className="db-export-select"
              value={voiceId}
              disabled={!voices?.length}
              onChange={(event) => setVoiceId(event.target.value)}
            >
              {voices === null && <option value="">Loading voices…</option>}
              {voices?.length === 0 && <option value="">No voice is downloaded</option>}
              {voices?.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <ol className="db-auto-video-plan">
            <li>
              {picturesSkipped
                ? 'Pictures are not added with this model, which draws diagrams unreliably. A larger model adds them.'
                : 'Add pictures where they would help most, keeping only those the model rates well. Sections that already have one are skipped.'}
            </li>
            <li>
              Summarize each section on slides with AI. Slide wording you wrote or hid is kept.
            </li>
            <li>{narrationPlan(narration, voice)}</li>
            <li>Make the video, ready to play here and save as MP4.</li>
          </ol>
          {!ready && (
            <p className="db-export-hint db-export-hint--error" role="alert">
              AI needs a model before it can make a video. Choose one in Settings.
            </p>
          )}
          {ready && !canSave && (
            <p className="db-export-hint db-export-hint--error" role="alert">
              Save the document in a folder first: the narration and pictures are saved beside it.
            </p>
          )}
        </div>
      ) : (
        <div className="db-auto-video-progress">
          <ol className="db-auto-video-steps" aria-label="Steps">
            {AUTO_VIDEO_STEPS.map((step) => {
              const state =
                step === 'video' && (phase === 'rendering' || phase === 'done')
                  ? renderState(phase, exportHook)
                  : steps[step];
              return (
                <li
                  key={step}
                  className={`db-auto-video-step db-auto-video-step--${state.status}`}
                  aria-current={state.status === 'running' ? 'step' : undefined}
                >
                  <span className="db-auto-video-step-mark" aria-hidden="true">
                    {STEP_MARKS[state.status]}
                  </span>
                  <span className="db-auto-video-step-body">
                    <span className="db-auto-video-step-label">{AUTO_VIDEO_STEP_LABELS[step]}</span>
                    {state.detail && (
                      <span
                        className="db-auto-video-step-detail"
                        role={state.status === 'running' ? 'status' : undefined}
                      >
                        {state.detail}
                      </span>
                    )}
                    {state.status === 'running' && state.total !== null && state.total > 0 && (
                      <progress
                        max={state.total}
                        value={state.done ?? 0}
                        aria-label={`${AUTO_VIDEO_STEP_LABELS[step]} progress`}
                      />
                    )}
                    {state.warning && (
                      <span className="db-auto-video-step-warning">{state.warning}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
          {/* Mounted for the whole render so the first frame has somewhere to
              go; shown once it has drawn one. */}
          {phase === 'rendering' && (
            <figure className="db-auto-video-result db-auto-video-preview" hidden={!previewShown}>
              <canvas
                ref={previewCanvasRef}
                className="db-auto-video-player"
                role="img"
                aria-label="Preview of the video as it is made"
              />
              <figcaption className="db-auto-video-preview-caption">
                Preview, without sound · <span ref={previewTimeRef} />
              </figcaption>
            </figure>
          )}
          {phase === 'done' && exportHook.downloadUrl && (
            <div className="db-auto-video-result">
              <video
                className="db-auto-video-player"
                // A moment in, so the player shows the opening slide rather than black.
                src={`${exportHook.downloadUrl}#t=0.5`}
                preload="metadata"
                controls
                aria-label="The finished video"
              />
              {saveState === 'saved' && <p role="status">The video is saved.</p>}
              {saveError && (
                <p className="db-export-hint db-export-hint--error" role="alert">
                  {saveError}
                </p>
              )}
              {reports.summarize && (result?.slides?.refined ?? 0) > 0 && (
                <AiReportButton
                  feature="Auto-create presentation video"
                  getOutput={() => aiSlidesText(sourceRef.current)}
                  model={model?.id ?? null}
                />
              )}
            </div>
          )}
          {phase === 'failed' && exportHook.state === 'error' && exportHook.error && (
            <p className="db-export-hint db-export-hint--error" role="alert">
              {exportHook.error}
            </p>
          )}
          {phase === 'stopped' && (
            <p role="status">Stopped. What finished is kept in the document.</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

const STEP_MARKS: Readonly<Record<StepState['status'], string>> = {
  pending: '○',
  running: '…',
  done: '✓',
  skipped: '✓',
  failed: '✕',
  stopped: '■',
};

/** The video step while it renders, from the export's own progress. */
function renderState(
  phase: 'rendering' | 'done',
  video: ReturnType<typeof useVideoExport>,
): StepState {
  if (phase === 'done') {
    const megabytes = (video.fileSize / (1024 * 1024)).toFixed(1);
    return {
      status: 'done',
      detail: `${String(Math.round(video.duration))} s of video, ${megabytes} MB.`,
      done: null,
      total: null,
      ...(video.audioSkippedReason ? { warning: video.audioSkippedReason } : {}),
    };
  }
  return {
    status: 'running',
    detail: video.phase || 'Rendering the video…',
    done: Math.round(video.progress),
    total: 100,
  };
}
