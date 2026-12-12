/**
 * A proposed change to a note as rows to show: the lines taken out, the lines
 * put in, and a little of what surrounds them.
 *
 * Small enough to sit inside a chat card, where a side-by-side editor has no
 * room. A Markdown paragraph is one line, so a reworded sentence would show
 * as a whole paragraph out and a whole paragraph in; where lines pair up, the
 * part that actually differs is marked within them.
 */
import { lineHunks } from '@bendyline/docblocks/document';

export type DiffRow =
  | { readonly kind: 'context'; readonly text: string }
  | {
      readonly kind: 'removed' | 'added';
      readonly text: string;
      /** The part of the line that differs from its counterpart, as `[start, end)`. */
      readonly mark?: readonly [number, number];
    }
  /** Unchanged lines left out between two changes. */
  | { readonly kind: 'gap'; readonly lines: number };

/** Unchanged lines shown either side of a change. */
const CONTEXT_LINES = 2;

function marks(
  before: string,
  after: string,
): { before?: readonly [number, number]; after?: readonly [number, number] } {
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  // Lines with nothing in common are simply different lines.
  if (prefix + suffix < 4) return {};
  return {
    ...(before.length - suffix > prefix ? { before: [prefix, before.length - suffix] } : {}),
    ...(after.length - suffix > prefix ? { after: [prefix, after.length - suffix] } : {}),
  };
}

/**
 * The rows for `base` becoming `proposed`. Empty when they are the same; null
 * when they differ by more than is worth comparing line by line.
 */
export function diffRows(base: string, proposed: string): DiffRow[] | null {
  const compared = lineHunks(base, proposed);
  if (!compared) return null;
  const { baseLines, otherLines, hunks } = compared;
  const rows: DiffRow[] = [];
  let shown = 0;
  for (const [at, hunk] of hunks.entries()) {
    const from = Math.max(shown, hunk.baseStart - CONTEXT_LINES);
    if (from > shown) rows.push({ kind: 'gap', lines: from - shown });
    for (let line = from; line < hunk.baseStart; line += 1) {
      rows.push({ kind: 'context', text: baseLines[line] ?? '' });
    }
    const removed = baseLines.slice(hunk.baseStart, hunk.baseEnd);
    const added = otherLines.slice(hunk.otherStart, hunk.otherEnd);
    const paired = removed.length === added.length;
    const pairs = removed.map((text, index) => (paired ? marks(text, added[index] ?? '') : {}));
    removed.forEach((text, index) => {
      const mark = pairs[index]?.before;
      rows.push({ kind: 'removed', text, ...(mark ? { mark } : {}) });
    });
    added.forEach((text, index) => {
      const mark = pairs[index]?.after;
      rows.push({ kind: 'added', text, ...(mark ? { mark } : {}) });
    });
    // Never past the next change: its lines are shown as changed, not as context.
    const until = Math.min(
      baseLines.length,
      hunk.baseEnd + CONTEXT_LINES,
      hunks[at + 1]?.baseStart ?? baseLines.length,
    );
    for (let line = hunk.baseEnd; line < until; line += 1) {
      rows.push({ kind: 'context', text: baseLines[line] ?? '' });
    }
    shown = until;
  }
  // The final newline of a file is a last empty "line" nobody reads as one.
  const tail = baseLines.length - shown;
  const blankTail = tail === 1 && baseLines[baseLines.length - 1] === '';
  if (hunks.length > 0 && tail > 0 && !blankTail) rows.push({ kind: 'gap', lines: tail });
  return rows.filter(
    (row, index) => !(index === rows.length - 1 && row.kind === 'context' && row.text === ''),
  );
}
