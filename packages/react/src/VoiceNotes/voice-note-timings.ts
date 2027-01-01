/**
 * Word timings for a narrated document, matched from the transcript kept
 * beside its recording.
 *
 * Squisq reads timings from `<audio>.timing.json` (its v3 sidecar). The
 * transcript says when each heard word was spoken; Squisq's
 * `alignTranscript` matches those words to the document's own words, so the
 * timings follow the text as it is now, after a cleanup or any other edit.
 */

import {
  decodeVoiceNoteTranscript,
  documentNarrationSrc,
  timingPathFor,
  transcriptPathFor,
  type VoiceNoteTranscript,
} from '@bendyline/docblocks/voice-notes';
import type { ContentContainer } from '@bendyline/squisq/storage';

/** Fewer matched words than this share of the document leaves timings alone. */
const MIN_MATCHED_SHARE = 0.2;

export interface TimingSidecar {
  readonly bytes: Uint8Array;
  readonly matchedWords: number;
  readonly spokenWords: number;
}

/**
 * The timing sidecar for `markdown`, or null when the document has no text
 * to match or too little of it was heard in the recording.
 */
export async function buildTimingSidecar(
  markdown: string,
  transcript: VoiceNoteTranscript,
): Promise<TimingSidecar | null> {
  const [{ parseMarkdown }, { markdownToDoc }, narration] = await Promise.all([
    import('@bendyline/squisq/markdown'),
    import('@bendyline/squisq/doc'),
    import('@bendyline/squisq/narration'),
  ]);
  const doc = markdownToDoc(parseMarkdown(markdown));
  const script = narration.buildNarrationScript(doc);
  if (!script.tokens.some((token) => token.spoken)) return null;
  const alignment = narration.alignTranscript({
    script,
    durationSec: transcript.durationSec,
    segments: transcript.segments.map((segment) => ({
      text: segment.text,
      startSec: segment.start,
      endSec: segment.end,
      ...(segment.words?.length
        ? {
            words: segment.words.map((word) => ({
              text: word.text,
              startSec: word.start,
              endSec: word.end,
            })),
          }
        : {}),
    })),
  });
  if (alignment.matchedWords < Math.max(3, alignment.spokenWords * MIN_MATCHED_SHARE)) {
    return null;
  }
  const payload = narration.buildNarrationTimingJson(script, alignment, transcript.durationSec, {
    generator: { name: transcript.provider, method: 'transcript-align' },
  });
  return {
    bytes: new TextEncoder().encode(`${JSON.stringify(payload, null, 2)}\n`),
    matchedWords: alignment.matchedWords,
    spokenWords: alignment.spokenWords,
  };
}

/**
 * Match the document's narration timings again from its kept transcript,
 * after an edit (Clean up notes) changed many words. `container` is the
 * editor's, which resolves the document's own media paths. Resolves the new
 * sidecar, or null when there is no transcript or too little matched.
 */
export async function rebuildTimingsFromTranscript(
  container: ContentContainer,
  markdown: string,
): Promise<TimingSidecar | null> {
  const src = documentNarrationSrc(markdown);
  if (!src) return null;
  const bytes = await container.readFile(transcriptPathFor(src));
  if (!bytes) return null;
  const transcript = decodeVoiceNoteTranscript(new Uint8Array(bytes));
  if (!transcript) return null;
  const sidecar = await buildTimingSidecar(markdown, transcript);
  if (!sidecar) return null;
  await container.writeFile(timingPathFor(src), sidecar.bytes, 'application/json');
  return sidecar;
}
