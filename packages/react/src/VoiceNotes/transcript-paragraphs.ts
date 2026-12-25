/**
 * Turn what a recognizer heard into paragraphs a person can read.
 *
 * Speech has no paragraph marks, but it has pauses. A long pause between two
 * stretches of speech starts a new paragraph, and a paragraph that runs long
 * is broken at the next sentence end, so a ten-minute note never arrives as
 * one block.
 */

import type { VoiceNoteTranscriptSegment } from '@bendyline/docblocks/voice-notes';

/** A pause at least this long starts a new paragraph. */
const PARAGRAPH_PAUSE_SEC = 1.6;
/** Past this, a paragraph ends at the next sentence end. */
const SOFT_PARAGRAPH_CHARACTERS = 700;

function joinText(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

/** Paragraphs of plain text, in order. Segments must be on one timeline. */
export function transcriptParagraphs(segments: readonly VoiceNoteTranscriptSegment[]): string[] {
  const paragraphs: string[] = [];
  let current = '';
  let lastEnd: number | null = null;
  for (const segment of segments) {
    const text = segment.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const pause = lastEnd === null ? 0 : segment.start - lastEnd;
    const sentenceEnded = /[.!?…]["”’)]?$/u.test(current);
    if (
      current &&
      (pause >= PARAGRAPH_PAUSE_SEC ||
        (current.length >= SOFT_PARAGRAPH_CHARACTERS && sentenceEnded))
    ) {
      paragraphs.push(current);
      current = '';
    }
    current = joinText(current, text);
    lastEnd = segment.end;
  }
  if (current) paragraphs.push(current);
  return paragraphs.map((paragraph) =>
    // A new paragraph reads as a sentence.
    paragraph.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()),
  );
}
