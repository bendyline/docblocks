/**
 * Clean up notes, as a dialog over the open document: run the quick pass
 * (and AI, when it is ready and wanted), show what would change, and apply
 * it as one undoable edit after keeping a version of the text before.
 *
 * Mounted inside Squisq's editor, so it edits through the editor's own
 * `replaceAll` and the session stays the only writer of the document. For a
 * narrated document with a kept transcript, its timings are matched again
 * afterwards, so playback still follows the words.
 */

import { useEffect, useRef, useState } from 'react';
import type { DocBlocksHostAiAPI } from '@bendyline/docblocks/host';
import { useEditorContext } from '@bendyline/squisq-editor-react';
import { Dialog } from '../components/Dialog.js';
import { unavailableSentence, useOptionalAiStatus } from '../Ai/ai-status.js';
import { rebuildTimingsFromTranscript } from '../VoiceNotes/voice-note-timings.js';
import {
  changedParagraphs,
  cleanUpNotes,
  type CleanUpNotesResult,
} from '@bendyline/docblocks-engine/ai/notes-cleanup';

const PREVIEW_LIMIT = 40;

type Phase =
  | { readonly kind: 'ready' }
  | { readonly kind: 'running'; readonly done: number; readonly total: number }
  | { readonly kind: 'review'; readonly base: string; readonly result: CleanUpNotesResult }
  | { readonly kind: 'error'; readonly message: string };

function summaryOf(result: CleanUpNotesResult, usedAi: boolean): string {
  if (result.refused) {
    return 'Cleaning up would have changed more than the wording, so nothing was changed.';
  }
  const parts: string[] = [];
  parts.push(
    result.quickChanged === 0
      ? 'No filler words or repeats were found.'
      : `Fillers and repeats were removed in ${result.quickChanged} ${
          result.quickChanged === 1 ? 'paragraph' : 'paragraphs'
        }.`,
  );
  if (usedAi) {
    parts.push(
      result.rewritten === 0
        ? 'AI suggested no rewrites.'
        : `AI tidied ${result.rewritten} ${result.rewritten === 1 ? 'paragraph' : 'paragraphs'}.`,
    );
    if (result.kept > 0) {
      parts.push(
        `${result.kept} ${result.kept === 1 ? 'paragraph keeps' : 'paragraphs keep'} the wording it had, because AI’s version could not be trusted.`,
      );
    }
  }
  return parts.join(' ');
}

export function CleanUpNotesDialog({
  ai,
  onClose,
}: {
  /** Offer the AI pass; absent where AI is not offered. */
  ai?: DocBlocksHostAiAPI;
  onClose: () => void;
}) {
  const {
    markdownSource,
    replaceAll,
    saveVersion,
    versioning,
    workspaceContainer,
    bumpMediaRevision,
  } = useEditorContext();
  const status = useOptionalAiStatus(ai);
  const aiReady = ai !== undefined && status?.kind === 'ready' && status.model !== null;
  const [useAi, setUseAi] = useState(true);
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' });
  const [applying, setApplying] = useState(false);
  const run = useRef<AbortController | null>(null);
  const sourceRef = useRef(markdownSource);
  sourceRef.current = markdownSource;
  const startRef = useRef<HTMLButtonElement>(null);

  useEffect(
    () => () => {
      run.current?.abort();
      run.current = null;
    },
    [],
  );

  const withAi = aiReady && useAi;

  const start = async () => {
    if (run.current) return;
    const controller = new AbortController();
    run.current = controller;
    const base = sourceRef.current;
    setPhase({ kind: 'running', done: 0, total: 0 });
    try {
      const result = await cleanUpNotes(base, {
        ...(withAi && ai ? { ai } : {}),
        signal: controller.signal,
        onProgress: ({ done, total }) => setPhase({ kind: 'running', done, total }),
      });
      if (!controller.signal.aborted) setPhase({ kind: 'review', base, result });
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        setPhase({
          kind: 'error',
          message: error instanceof Error ? error.message : 'Cleaning up did not finish.',
        });
      } else {
        setPhase({ kind: 'ready' });
      }
    } finally {
      if (run.current === controller) run.current = null;
    }
  };

  const apply = async (base: string, output: string) => {
    if (sourceRef.current !== base) {
      setPhase({
        kind: 'error',
        message: 'The document changed while this ran. Clean up again to include your changes.',
      });
      return;
    }
    setApplying(true);
    try {
      if (versioning) {
        await saveVersion({ content: base }).catch(() => undefined);
      }
      replaceAll(output);
      if (workspaceContainer) {
        const rebuilt = await rebuildTimingsFromTranscript(workspaceContainer, output).catch(
          () => null,
        );
        if (rebuilt) bumpMediaRevision();
      }
      onClose();
    } finally {
      setApplying(false);
    }
  };

  const changes = phase.kind === 'review' ? changedParagraphs(phase.base, phase.result.output) : [];
  const running = phase.kind === 'running';

  return (
    <Dialog
      title="Clean up notes"
      size="wide"
      onClose={() => {
        run.current?.abort();
        onClose();
      }}
      closeOnBackdrop={!running}
      initialFocusRef={startRef}
      className="db-cleanup-dialog"
      footer={
        <>
          {running ? (
            <button
              type="button"
              className="db-git-secondary-btn"
              onClick={() => run.current?.abort()}
            >
              Stop
            </button>
          ) : (
            <button type="button" className="db-git-secondary-btn" onClick={onClose}>
              Cancel
            </button>
          )}
          {phase.kind === 'review' ? (
            <button
              type="button"
              className="db-git-primary-btn"
              disabled={applying || changes.length === 0}
              onClick={() => void apply(phase.base, phase.result.output)}
            >
              Apply
            </button>
          ) : (
            <button
              ref={startRef}
              type="button"
              className="db-git-primary-btn"
              disabled={running || !markdownSource.trim()}
              onClick={() => void start()}
            >
              Clean up
            </button>
          )}
        </>
      }
    >
      <p>
        Takes out what speech leaves behind: “um”, “uh” and “erm”, stutters, words and short phrases
        said twice, and pause dots. Only paragraph text changes; headings, lists, links, code and
        recordings stay as they are.
      </p>
      {ai && (
        <label className="db-cleanup-ai">
          <input
            type="checkbox"
            checked={withAi}
            disabled={!aiReady || running || phase.kind === 'review'}
            onChange={(event) => setUseAi(event.currentTarget.checked)}
          />
          <span>
            Also tidy each paragraph with AI: false starts, grammar and punctuation, keeping every
            fact.
          </span>
        </label>
      )}
      {ai && !aiReady && <p className="db-narration-note">{unavailableSentence(status)}</p>}
      {running && (
        <p role="status" className="db-narration-status">
          {phase.total > 0
            ? `Tidying paragraph ${Math.min(phase.done + 1, phase.total)} of ${phase.total}…`
            : 'Cleaning up…'}
        </p>
      )}
      {phase.kind === 'error' && (
        <p className="db-settings-ai-error" role="alert">
          {phase.message}
        </p>
      )}
      {phase.kind === 'review' && (
        <>
          <p role="status">{summaryOf(phase.result, withAi)}</p>
          {changes.length > 0 && (
            <ol className="db-cleanup-changes" aria-label="Changes">
              {changes.slice(0, PREVIEW_LIMIT).map((change, index) => (
                <li key={index} className="db-cleanup-change">
                  <del aria-label="Before">{change.before}</del>
                  <ins aria-label="After">{change.after}</ins>
                </li>
              ))}
            </ol>
          )}
          {changes.length > PREVIEW_LIMIT && (
            <p className="db-narration-note">
              And {changes.length - PREVIEW_LIMIT} more. Apply keeps a version of the text before,
              and Undo takes it all back.
            </p>
          )}
          {changes.length > 0 && changes.length <= PREVIEW_LIMIT && (
            <p className="db-narration-note">
              Apply keeps a version of the text before, and Undo takes it all back.
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}
