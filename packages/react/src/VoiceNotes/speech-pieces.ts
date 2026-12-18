/**
 * Cut a recording into pieces a speech recognizer takes one at a time.
 *
 * Whisper hears 30 seconds at once, so each piece is at most 29 seconds,
 * and each cut falls at the quietest moment near that limit rather than in
 * the middle of a word. Squisq does the same for "Update timings from
 * audio"; its cutter is not public, so this is DocBlocks' own.
 */

export interface SpeechPiece {
  /** First sample, inclusive. */
  readonly from: number;
  /** Last sample, exclusive. */
  readonly to: number;
}

const MAX_PIECE_SEC = 29;
/** How far back from the limit a quiet moment is looked for. */
const SEARCH_SEC = 6;
/** Frames the quiet is measured over. */
const FRAME_SEC = 0.05;
/** A last scrap shorter than this joins the piece before it. */
const MIN_SCRAP_SEC = 1;

function frameEnergy(pcm: Float32Array, from: number, length: number): number {
  let sum = 0;
  const end = Math.min(pcm.length, from + length);
  for (let index = from; index < end; index += 1) sum += pcm[index]! * pcm[index]!;
  return sum / Math.max(1, end - from);
}

/** Pieces covering every sample of `pcm`, in order. */
export function cutSpeechPieces(pcm: Float32Array, sampleRate: number): SpeechPiece[] {
  const max = Math.floor(MAX_PIECE_SEC * sampleRate);
  const search = Math.floor(SEARCH_SEC * sampleRate);
  const frame = Math.max(1, Math.floor(FRAME_SEC * sampleRate));
  const scrap = Math.floor(MIN_SCRAP_SEC * sampleRate);
  const pieces: SpeechPiece[] = [];
  let from = 0;
  while (from < pcm.length) {
    if (pcm.length - from <= max) {
      pieces.push({ from, to: pcm.length });
      break;
    }
    const limit = from + max;
    let cut = limit;
    let quietest = Number.POSITIVE_INFINITY;
    for (let at = limit - frame; at >= Math.max(from + frame, limit - search); at -= frame) {
      const energy = frameEnergy(pcm, at, frame);
      if (energy < quietest) {
        quietest = energy;
        cut = at + Math.floor(frame / 2);
      }
    }
    pieces.push({ from, to: cut });
    from = cut;
  }
  const last = pieces[pieces.length - 1];
  if (pieces.length > 1 && last && last.to - last.from < scrap) {
    pieces.pop();
    const before = pieces.pop()!;
    pieces.push({ from: before.from, to: last.to });
  }
  return pieces;
}
