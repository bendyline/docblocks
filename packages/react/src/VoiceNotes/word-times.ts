/**
 * When each word of a document is spoken in its narration recording.
 *
 * The timing sidecar gives a time for each word of the text it was matched
 * against (its `sourceText`). The document on screen may have changed a
 * little since; its words are lined up with the sidecar's in order, so a
 * word still there keeps its time and a word typed since takes the time of
 * the words around it.
 */

/** A word on screen: its text and where it sits (editor positions, or any offsets). */
export interface PlacedWord {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

/** A word of the recording's text and when it is spoken. */
export interface TimedWord {
  readonly text: string;
  readonly time: number;
}

/** How words compare: case, punctuation and quotes do not matter. */
export function wordKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/[^\p{L}\p{N}']+/gu, '');
}

/** Words of `text` with their offsets, split on white space. */
export function splitWords(text: string): PlacedWord[] {
  const words: PlacedWord[] = [];
  const pattern = /\S+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    words.push({ text: match[0], from: match.index, to: match.index + match[0].length });
  }
  return words;
}

/**
 * The timed words of a sidecar: each word of `sourceText` with the time of
 * the bookmark that starts at it. Words without one are left out.
 */
export function timedWordsOf(
  sourceText: string,
  bookmarks: readonly { readonly charOffset: number; readonly time: number }[],
): TimedWord[] {
  const times = new Map<number, number>();
  for (const bookmark of bookmarks) {
    if (Number.isFinite(bookmark.time)) times.set(bookmark.charOffset, bookmark.time);
  }
  const words: TimedWord[] = [];
  for (const word of splitWords(sourceText)) {
    const time = times.get(word.from);
    if (time !== undefined) words.push({ text: word.text, time });
  }
  return words;
}

/** How far ahead either side is searched to line up again after an edit. */
const RESYNC_WINDOW = 48;

/**
 * For each screen word, the index of the timed word it is, or -1. Greedy
 * and local: equal words pair in order, and after a difference the nearest
 * point where both line up again (within a window) is taken.
 */
export function matchWords(screen: readonly string[], timed: readonly string[]): Int32Array {
  const pairs = new Int32Array(screen.length).fill(-1);
  let i = 0;
  let j = 0;
  while (i < screen.length && j < timed.length) {
    if (screen[i] === timed[j]) {
      pairs[i] = j;
      i += 1;
      j += 1;
      continue;
    }
    let moved = false;
    for (let step = 1; step <= RESYNC_WINDOW && !moved; step += 1) {
      if (j + step < timed.length && screen[i] === timed[j + step]) {
        // The recording has words the screen no longer does.
        j += step;
        moved = true;
      } else if (i + step < screen.length && screen[i + step] === timed[j]) {
        // Words typed on screen since.
        i += step;
        moved = true;
      }
    }
    if (!moved) {
      i += 1;
      j += 1;
    }
  }
  return pairs;
}

export interface WordTimeline {
  /** When the screen word at `index` is spoken, or null when nothing is timed. */
  timeOf(index: number): number | null;
  /** The screen word being spoken at `seconds`, or -1 before the first. */
  wordAt(seconds: number): number;
  /** How many screen words are matched to the recording. */
  readonly matched: number;
}

/** Line up the screen's words with a recording's timed words. */
export function buildWordTimeline(
  screen: readonly PlacedWord[],
  timed: readonly TimedWord[],
): WordTimeline {
  const screenKeys = screen.map((word) => wordKey(word.text));
  const timedKeys = timed.map((word) => wordKey(word.text));
  const pairs = matchWords(screenKeys, timedKeys);
  /** Screen word → time, for matched words only. */
  const known: { index: number; time: number }[] = [];
  for (let index = 0; index < pairs.length; index += 1) {
    const pair = pairs[index]!;
    if (pair >= 0 && screenKeys[index]) known.push({ index, time: timed[pair]!.time });
  }
  return {
    matched: known.length,
    timeOf(index) {
      if (known.length === 0) return null;
      // The last matched word at or before `index`, else the first after it.
      let low = 0;
      let high = known.length - 1;
      let best = -1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if (known[middle]!.index <= index) {
          best = middle;
          low = middle + 1;
        } else high = middle - 1;
      }
      return best >= 0 ? known[best]!.time : known[0]!.time;
    },
    wordAt(seconds) {
      let low = 0;
      let high = known.length - 1;
      let best = -1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if (known[middle]!.time <= seconds) {
          best = middle;
          low = middle + 1;
        } else high = middle - 1;
      }
      return best >= 0 ? known[best]!.index : -1;
    },
  };
}
