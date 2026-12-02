/**
 * Generate narration for a document and save it the way a recorded take is
 * saved: an audio file and v3 timing sidecar in `<doc>_files/`, plus the
 * document-anchored `{[audio … anchor=document]}` preamble line. Play mode,
 * block timing and video export then use it with no special casing.
 *
 * Audio streams straight into Squisq's encoder as each sentence arrives, so a
 * long document never sits in memory as raw float samples. If the app leaves
 * the screen partway, generation waits and picks up after the last sentence
 * it heard once the app is back.
 *
 * This is the run without React: Generate narration (`useGenerateNarration`)
 * and Auto-create presentation video both call it.
 */

import type { ContentContainer } from '@bendyline/squisq/storage';
import type { MediaProvider } from '@bendyline/squisq/schemas';
import {
  buildNarrationSavePlan,
  executeNarrationSave,
} from '@bendyline/squisq-editor-react/teleprompter';
import type { DocBlocksHostSpeechAPI } from '@bendyline/docblocks/host';
import {
  synthesizeResumably,
  watchPageInterruptions,
  type PageInterruptions,
} from './resumable-synthesis.js';
import { planSpeech } from './speakable-text.js';
import { buildTtsAlignment, spokenSpanForChunk, type SpokenSpan } from './tts-narration.js';

/** The provenance stamped into the sidecar's `generator`. */
export const TTS_NARRATION_GENERATOR = { name: 'docblocks-kokoro', method: 'tts' } as const;

/** A document already carries a document-anchored narration line. */
export function hasDocumentNarration(markdown: string): boolean {
  return /\{\[audio\b[^\]]*\banchor=document\b[^\]]*\]\}/u.test(markdown);
}

export interface NarrationProgress {
  readonly done: number;
  readonly total: number;
  /** The app left the screen partway; this part continues where it stopped. */
  readonly resuming: boolean;
}

export interface GenerateNarrationOptions {
  readonly synthesize: NonNullable<DocBlocksHostSpeechAPI['synthesize']>;
  /** Voice id, or omitted for the voice chosen in Settings. */
  readonly voice?: string;
  /** Where the audio and its timing sidecar are saved. */
  readonly mediaProvider: MediaProvider;
  readonly container: ContentContainer | null;
  /** The live document: narrated when the run starts, and written when it saves. */
  readonly getMarkdownSource: () => string;
  readonly setMarkdownSource: (next: string) => void;
  readonly bumpMediaRevision?: () => void;
  readonly signal: AbortSignal;
  /** Watches the app leaving the screen; one is made over `document` when left out. */
  readonly page?: PageInterruptions;
  readonly onProgress?: (progress: NarrationProgress) => void;
  /** Synthesis finished; the audio is being encoded and saved. */
  readonly onSaving?: () => void;
}

export interface GeneratedNarration {
  readonly durationSec: number;
  /** The voice the engine spoke in, when it said. */
  readonly voice: string | null;
}

/**
 * Narrate the whole document and save it as its narration track, replacing
 * any it had (the old audio file stays in the document's folder). Resolves
 * null when stopped. Throws when there is nothing to narrate, or the engine
 * or a save fails.
 */
export async function generateNarration(
  options: GenerateNarrationOptions,
): Promise<GeneratedNarration | null> {
  const { signal, synthesize } = options;
  const ownPage = options.page ? null : watchPageInterruptions(document);
  const page = options.page ?? ownPage!;
  try {
    options.onProgress?.({ done: 0, total: 1, resuming: false });
    const [plan, { createAudioFileEncoder }] = await Promise.all([
      planSpeech(options.getMarkdownSource()),
      import('@bendyline/squisq-video-react/encoder'),
    ]);
    if (signal.aborted) return null;
    if (plan.segments.length === 0) throw new Error('There is nothing to narrate yet.');
    const encoder = await createAudioFileEncoder({
      format: 'opus-webm',
      sampleRate: 24_000,
      channels: 1,
    });
    try {
      const spans: SpokenSpan[] = [];
      let elapsed = 0;
      let voice: string | null = null;
      // Appends are ordered: each waits for the one before it.
      let appending: Promise<void> = Promise.resolve();
      const total = plan.segments.length;
      for (const [index, segment] of plan.segments.entries()) {
        if (signal.aborted) return null;
        options.onProgress?.({ done: index, total, resuming: false });
        let resuming = false;
        const spoke = await synthesizeResumably({
          text: segment.text,
          ...(options.voice ? { voice: options.voice } : {}),
          synthesize,
          page,
          signal,
          onInterrupted: () => {
            resuming = true;
            options.onProgress?.({ done: index, total, resuming: true });
          },
          onChunk: (chunk) => {
            if (resuming) {
              resuming = false;
              options.onProgress?.({ done: index, total, resuming: false });
            }
            spans.push(spokenSpanForChunk(chunk, segment, elapsed));
            elapsed += chunk.durationSec;
            const samples = new Float32Array(chunk.pcm);
            appending = appending.then(() => encoder.append([samples]));
          },
        });
        voice = spoke ?? voice;
        if (signal.aborted) return null;
      }
      await appending;
      if (signal.aborted) return null;
      options.onSaving?.();
      const audio = await encoder.finish();
      const recordedVoice = voice ?? options.voice ?? null;
      const savePlan = buildNarrationSavePlan({
        script: plan.script,
        alignment: buildTtsAlignment(plan.script, spans, elapsed),
        durationSec: elapsed,
        // Squisq's recorder extensions carry the dot (".webm").
        audioExt: `.${encoder.extension}`,
        cameraExt: null,
        generator: {
          ...TTS_NARRATION_GENERATOR,
          ...(recordedVoice ? { voice: recordedVoice } : {}),
        },
      });
      await executeNarrationSave(
        savePlan,
        { audioBlob: audio, audioMime: encoder.mimeType, cameraBlob: null, cameraMime: null },
        {
          mediaProvider: options.mediaProvider,
          container: options.container,
          getMarkdownSource: options.getMarkdownSource,
          setMarkdownSource: options.setMarkdownSource,
          bumpMediaRevision: options.bumpMediaRevision ?? (() => undefined),
        },
      );
      if (signal.aborted) return null;
      return { durationSec: elapsed, voice: recordedVoice };
    } finally {
      if (signal.aborted) await encoder.cancel().catch(() => undefined);
    }
  } finally {
    ownPage?.dispose();
  }
}

/** The document's narration as it stands, for deciding whether to make it again. */
export interface DocumentNarration {
  /** A person recorded it, rather than DocBlocks generating it. */
  readonly recorded: boolean;
  /** The voice that spoke a generated take, when its sidecar says. */
  readonly voice: string | null;
  /**
   * It still matches the document's narrated text, so play mode and video
   * export follow it (edits small enough to re-anchor count as matching).
   */
  readonly fits: boolean;
}

/**
 * Read the document's narration take: who made it, in what voice, and
 * whether it still fits the text. Null when the document has none, or its
 * timing cannot be read.
 */
export async function readDocumentNarration(
  markdown: string,
  container: ContentContainer,
): Promise<DocumentNarration | null> {
  if (!hasDocumentNarration(markdown)) return null;
  const [{ parseMarkdown }, { markdownToDoc, resolveAudioMapping }, narration] = await Promise.all([
    import('@bendyline/squisq/markdown'),
    import('@bendyline/squisq/doc'),
    import('@bendyline/squisq/narration'),
  ]);
  const doc = markdownToDoc(parseMarkdown(markdown));
  const clip = (doc.documentMedia ?? []).find((item) => item.anchor === 'document' && item.src);
  if (!clip) return null;
  const data = await container.readFile(`${clip.src}.timing.json`).catch(() => null);
  const timing = data ? narration.parseNarrationTimingJson(data) : null;
  if (!timing) return null;
  const mapped = await resolveAudioMapping(doc, container).catch(() => doc);
  const current = narration.buildNarrationScript(doc).sourceText;
  return {
    recorded: timing.generator?.method !== 'tts',
    voice: timing.generator?.voice ?? null,
    fits: mapped.presentationNarration?.sourceText === current,
  };
}
