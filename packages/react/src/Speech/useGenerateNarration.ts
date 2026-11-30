/**
 * Generate narration for the open document (`generate-narration.ts` does the
 * work) and report where it stands. The screen stays on while it runs.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useEditorContext } from '@bendyline/squisq-editor-react';
import type { DocBlocksHostSpeechAPI } from '@bendyline/docblocks/host';
import { useScreenWakeLock } from '../hooks/screen-wake-lock.js';
import { generateNarration } from './generate-narration.js';

export { hasDocumentNarration, TTS_NARRATION_GENERATOR } from './generate-narration.js';

export type GenerateNarrationState =
  | { readonly phase: 'idle' }
  | {
      readonly phase: 'generating';
      readonly done: number;
      readonly total: number;
      /** The app left the screen partway; this part continues where it stopped. */
      readonly resuming: boolean;
    }
  | { readonly phase: 'saving' }
  | { readonly phase: 'done'; readonly durationSec: number }
  | { readonly phase: 'error'; readonly message: string };

export interface GenerateNarration {
  readonly state: GenerateNarrationState;
  readonly available: boolean;
  generate(): void;
  cancel(): void;
  reset(): void;
}

export function useGenerateNarration(speech: DocBlocksHostSpeechAPI): GenerateNarration {
  const {
    markdownSource,
    setMarkdownSource,
    mediaProvider,
    workspaceContainer,
    bumpMediaRevision,
  } = useEditorContext();
  const [state, setState] = useState<GenerateNarrationState>({ phase: 'idle' });
  const sourceRef = useRef(markdownSource);
  sourceRef.current = markdownSource;
  const run = useRef<AbortController | null>(null);
  useScreenWakeLock(state.phase === 'generating' || state.phase === 'saving');

  const cancel = useCallback(() => {
    run.current?.abort();
    run.current = null;
    setState({ phase: 'idle' });
  }, []);

  useEffect(() => () => run.current?.abort(), []);

  const generate = useCallback(() => {
    const synthesize = speech.synthesize;
    if (!synthesize || !mediaProvider || run.current) return;
    const current = new AbortController();
    const { signal } = current;
    run.current = current;
    setState({ phase: 'generating', done: 0, total: 1, resuming: false });
    generateNarration({
      synthesize,
      mediaProvider,
      container: workspaceContainer,
      getMarkdownSource: () => sourceRef.current,
      setMarkdownSource,
      bumpMediaRevision,
      signal,
      onProgress: (progress) => {
        if (!signal.aborted) setState({ phase: 'generating', ...progress });
      },
      onSaving: () => {
        if (!signal.aborted) setState({ phase: 'saving' });
      },
    }).then(
      (made) => {
        if (signal.aborted || !made) return;
        run.current = null;
        setState({ phase: 'done', durationSec: made.durationSec });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        run.current = null;
        setState({
          phase: 'error',
          message: error instanceof Error ? error.message : 'Generating narration failed.',
        });
      },
    );
  }, [bumpMediaRevision, mediaProvider, setMarkdownSource, speech, workspaceContainer]);

  const reset = useCallback(() => {
    if (!run.current) setState({ phase: 'idle' });
  }, []);

  return {
    state,
    available: Boolean(speech.synthesize && mediaProvider),
    generate,
    cancel,
    reset,
  };
}
