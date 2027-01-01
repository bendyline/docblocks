/**
 * The row above a voice note: what to do next with it.
 *
 * Until its words are in, Transcribe leads (or the step that makes it
 * possible: setting up dictation, or the app that can do it). Once they are,
 * Clean up notes leads, and the recording can be played from any word.
 *
 * Mounted in Squisq's document header slot for every Markdown document, so
 * it also adds "Play from here" (any document whose narration has timings)
 * and "Clean up notes…" (any editable document) to the editor's context
 * menu. It renders a row only for a voice note: a document with a narration
 * recording that has no words yet, or whose words came from transcribing it.
 */

import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DocBlocksHostAiAPI, SpeechReadiness } from '@bendyline/docblocks/host';
import {
  documentNarrationSrc,
  hasNoBodyText,
  transcriptPathFor,
} from '@bendyline/docblocks/voice-notes';
import {
  useEditorContext,
  useEditorContextMenuItems,
  type EditorContextMenuItem,
} from '@bendyline/squisq-editor-react';
import type { SpeechInputProvider } from '@bendyline/squisq-editor-react/speech';
import { VoiceNoteIcon } from '../icons.js';
import {
  clearTranscriptionJob,
  startVoiceNoteTranscription,
  useTranscriptionJob,
  type TranscriptionProgress,
  type VoiceNoteTranscriptionHost,
} from './transcribe-voice-note.js';
import { useNarrationPlayback } from './useNarrationPlayback.js';

const CleanUpNotesDialog = lazy(() =>
  import('../Speech/CleanUpNotesDialog.js').then((module) => ({
    default: module.CleanUpNotesDialog,
  })),
);

/** The recognizer and how ready it is, from the shell. */
export interface VoiceNoteSpeech {
  readonly provider: SpeechInputProvider;
  /** Null while the host has not answered. */
  readonly readiness: SpeechReadiness | null;
  readonly openSettings: () => void;
}

/** How the strip reaches the workspace. Paths are workspace paths without a leading slash. */
export interface VoiceNoteFiles {
  /** The document's Markdown (the open one as the editor has it). */
  read(path: string): Promise<string>;
  /** Change a document (the open one through its session). */
  rewrite(path: string, change: (source: string) => string): Promise<void>;
  readFile(path: string): Promise<Uint8Array | null>;
  /** Write a file, replacing one already there. */
  writeFile(path: string, data: Uint8Array): Promise<void>;
}

export interface VoiceNoteStripProps {
  readonly workspaceId: string;
  /** The open document, without a leading slash. */
  readonly path: string;
  readonly files: VoiceNoteFiles;
  /** Absent where this device cannot transcribe at all. */
  readonly speech?: VoiceNoteSpeech;
  readonly ai?: DocBlocksHostAiAPI;
  readonly readOnly?: boolean;
}

function progressText(progress: TranscriptionProgress): string {
  switch (progress.phase) {
    case 'reading':
      return 'Reading the recording…';
    case 'transcribing':
      return progress.total > 1
        ? `Transcribing… part ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`
        : 'Transcribing…';
    case 'waiting':
      return 'Waiting for DocBlocks to come back on screen…';
    case 'writing':
      return 'Adding the words to your note…';
  }
}

export function VoiceNoteStrip({
  workspaceId,
  path,
  files,
  speech,
  ai,
  readOnly = false,
}: VoiceNoteStripProps) {
  const {
    markdownSource,
    tiptapEditor,
    workspaceContainer,
    mediaProvider,
    mediaRevision,
    editorMode,
  } = useEditorContext();
  const src = useMemo(() => documentNarrationSrc(markdownSource), [markdownSource]);
  const empty = useMemo(() => hasNoBodyText(markdownSource), [markdownSource]);
  const job = useTranscriptionJob(workspaceId, path);
  const playback = useNarrationPlayback({
    editor: tiptapEditor,
    src,
    container: workspaceContainer,
    mediaProvider,
    mediaRevision,
  });
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [transcribed, setTranscribed] = useState(false);

  // Whether the words came from transcribing: a transcript sits beside the recording.
  useEffect(() => {
    setTranscribed(false);
    if (!src || !workspaceContainer) return;
    let live = true;
    void workspaceContainer.exists(transcriptPathFor(src)).then(
      (exists) => {
        if (live) setTranscribed(exists);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [src, workspaceContainer, mediaRevision, job?.status]);

  const editable = !readOnly && editorMode === 'markdown';
  // The registration changes only when an item comes or goes; the playback
  // object is new on every render, so the items reach it through a ref.
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const canPlay = playback.available;
  const menuItems = useMemo<EditorContextMenuItem[]>(() => {
    const items: EditorContextMenuItem[] = [];
    if (canPlay) {
      items.push({
        id: 'docblocks-play-from-here',
        label: 'Play from here',
        group: 'docblocks-narration',
        when: (context) => context.view === 'wysiwyg',
        onSelect: (context) => playbackRef.current.playFromPoint(context.clientX, context.clientY),
      });
    }
    if (editable) {
      items.push({
        id: 'docblocks-clean-up-notes',
        label: 'Clean up notes…',
        group: 'docblocks-narration',
        when: 'always',
        onSelect: () => setCleanupOpen(true),
      });
    }
    return items;
  }, [canPlay, editable]);
  useEditorContextMenuItems(menuItems);

  const dialog = cleanupOpen ? (
    <Suspense fallback={null}>
      <CleanUpNotesDialog {...(ai ? { ai } : {})} onClose={() => setCleanupOpen(false)} />
    </Suspense>
  ) : null;

  const isVoiceNote = src !== null && (empty || transcribed || job !== null);
  if (!isVoiceNote) return dialog;

  const transcribe = () => {
    if (!speech) return;
    if (speech.readiness?.state === 'download-required') {
      speech.openSettings();
      return;
    }
    const host: VoiceNoteTranscriptionHost = {
      workspaceId,
      path,
      provider: speech.provider,
      read: () => files.read(path),
      rewrite: (change) => files.rewrite(path, change),
      readFile: (file) => files.readFile(file),
      writeFile: (file, data) => files.writeFile(file, data),
    };
    startVoiceNoteTranscription(host);
  };

  let status: string;
  let actions: ReactNode = null;
  if (job?.status === 'running') {
    status = progressText(job.progress);
    actions = (
      <button type="button" className="db-page-secondary" onClick={job.cancel}>
        Cancel
      </button>
    );
  } else if (job?.status === 'error') {
    status = job.message;
    actions = (
      <>
        {speech && editable && (
          <button type="button" className="db-page-primary" onClick={transcribe}>
            Try again
          </button>
        )}
        <button
          type="button"
          className="db-page-link"
          onClick={() => clearTranscriptionJob(workspaceId, path)}
        >
          Dismiss
        </button>
      </>
    );
  } else if (empty) {
    const readiness = speech?.readiness ?? null;
    if (!speech) {
      status = 'Transcribe this note in the DocBlocks desktop or phone app to get its words.';
    } else if (readiness === null) {
      status = 'Checking speech recognition…';
    } else if (readiness.state === 'unavailable') {
      status = readiness.reason ?? 'Transcription isn’t available on this device.';
    } else if (readiness.state === 'download-required') {
      status = 'Download a dictation model to transcribe this note.';
      actions = (
        <button type="button" className="db-page-primary" onClick={speech.openSettings}>
          Set up dictation
        </button>
      );
    } else {
      status = 'Your recording is saved. Transcribe it to get its words.';
      actions = (
        <button type="button" className="db-page-primary" disabled={!editable} onClick={transcribe}>
          Transcribe
        </button>
      );
    }
  } else {
    status =
      job?.status === 'done'
        ? job.timed
          ? 'Transcribed. Right-click a word to play the recording from it.'
          : 'Transcribed.'
        : 'Voice note';
    actions = (
      <>
        {editable && (
          <button type="button" className="db-page-primary" onClick={() => setCleanupOpen(true)}>
            Clean up notes
          </button>
        )}
        {playback.available && !playback.active && (
          <button
            type="button"
            className="db-page-secondary"
            onClick={() => {
              const selection = tiptapEditor?.state.selection;
              void playback.playFrom(selection && selection.from > 1 ? selection.from : null);
            }}
          >
            Play
          </button>
        )}
        {playback.active && (
          <>
            <button type="button" className="db-page-secondary" onClick={playback.togglePause}>
              {playback.playing ? 'Pause' : 'Resume'}
            </button>
            <button
              type="button"
              className="db-page-secondary"
              aria-label="Back 10 seconds"
              onClick={() => playback.back(10)}
            >
              −10 s
            </button>
            <button type="button" className="db-page-link" onClick={playback.stop}>
              Stop
            </button>
          </>
        )}
      </>
    );
  }

  return (
    <>
      <section className="db-voice-strip" aria-label="Voice note">
        <span className="db-voice-strip-icon" aria-hidden="true">
          <VoiceNoteIcon />
        </span>
        <p className="db-voice-strip-status" role={job?.status === 'error' ? 'alert' : 'status'}>
          {status}
        </p>
        {job?.status === 'running' && job.progress.phase === 'transcribing' && (
          <progress
            className="db-voice-strip-progress"
            max={Math.max(1, job.progress.total)}
            value={job.progress.done}
            aria-label="Transcription progress"
          />
        )}
        {actions && <div className="db-voice-strip-actions">{actions}</div>}
      </section>
      {dialog}
    </>
  );
}
