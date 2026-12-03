/**
 * A ranked passage's snippet as readable text.
 *
 * The live index quotes passages from the Markdown it chunked, so its
 * snippets carry the syntax: `## Present it {[content]}`, `**New File**`,
 * link targets, line breaks. The document's stored search text holds the
 * same lines rendered (what literal search and the editor's find bar match
 * against), each mapped to its source line, so the snippet is rebuilt from
 * the line in the passage's span holding the most of the words the index
 * highlighted.
 */

import { buildSnippet } from './search.js';
import type { SearchText } from './search-text.js';
import type { WorkspacePassageHit, WorkspaceSearchRange } from './types.js';

/** Words as the full-text index splits them: runs of letters and numbers. */
const WORD = /[\p{L}\p{N}\p{Co}][\p{L}\p{N}\p{M}\p{Co}]*/gu;

/** Longest snippet for a passage with no highlighted word, like a literal one. */
const EXCERPT_CHARACTERS = 200;

/** A word as the index compares it: without accents or case. */
function fold(word: string): string {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The passage's opening text, without headings when it has more than its heading. */
function excerpt(lines: readonly string[], kinds: readonly string[]): string {
  const body = lines.filter((_, index) => kinds[index] !== 'heading');
  const flat = (body.length > 0 ? body : lines).join(' ').replace(/\s+/gu, ' ').trim();
  if (flat.length <= EXCERPT_CHARACTERS) return flat;
  const cut = flat.lastIndexOf(' ', EXCERPT_CHARACTERS);
  return `${flat.slice(0, cut > EXCERPT_CHARACTERS / 2 ? cut : EXCERPT_CHARACTERS)}…`;
}

/**
 * `hit`'s snippet and match ranges in the rendered `text` of its document;
 * the hit's own when there is no rendered text in its span to use.
 */
export function readablePassageSnippet(
  hit: Pick<WorkspacePassageHit, 'snippet' | 'ranges' | 'lineStart' | 'lineEnd'>,
  text: SearchText | null,
): { readonly snippet: string; readonly ranges: readonly WorkspaceSearchRange[] } {
  if (!text) return hit;
  const lines: string[] = [];
  const kinds: string[] = [];
  for (let index = 0; index < text.lines.length; index += 1) {
    const line = text.sourceLines[index]!;
    if (line < hit.lineStart || line > hit.lineEnd || text.kinds[index] === 'frontmatter') {
      continue;
    }
    lines.push(text.lines[index]!);
    kinds.push(text.kinds[index]!);
  }
  if (lines.length === 0) return hit;

  const words = new Set(
    hit.ranges.map(([start, end]) => fold(hit.snippet.slice(start, end))).filter(Boolean),
  );
  let best: { readonly line: string; readonly ranges: WorkspaceSearchRange[] } | null = null;
  let bestDistinct = 0;
  if (words.size > 0) {
    for (const line of lines) {
      const ranges: WorkspaceSearchRange[] = [];
      const found = new Set<string>();
      for (const match of line.matchAll(WORD)) {
        const word = fold(match[0]);
        if (!words.has(word)) continue;
        ranges.push([match.index, match.index + match[0].length]);
        found.add(word);
      }
      // The line with the most different matched words; the first of equals.
      if (found.size > bestDistinct) {
        best = { line, ranges };
        bestDistinct = found.size;
      }
    }
  }
  if (best) return buildSnippet(best.line, best.ranges);
  // Found by meaning, or by words the rendered text does not show (a link's
  // target, the title): the passage's opening, nothing highlighted.
  return { snippet: excerpt(lines, kinds), ranges: [] };
}
