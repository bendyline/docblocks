/**
 * Clean up notes: take the debris of speech out of a document's prose.
 *
 * Two passes, both over paragraph prose only, located by source position, so
 * headings, lists' structure, code, tables, links and media lines are left
 * byte for byte:
 *
 * 1. The quick pass, no AI: filler sounds ("um", "uh", "erm"), stutters
 *    ("th- the"), a word or short phrase said twice ("I think I think"),
 *    pause dots and transcript cues. The rules are Text from narration's
 *    (`cleanNarrationText`) plus a few that only make sense for speech.
 * 2. Optionally, AI, one paragraph at a time, with the prompt tuned for
 *    spoken transcripts (`narrationRewriteRequest`): false starts, grammar,
 *    punctuation, with every fact kept. Paragraphs carrying their own
 *    formatting (links, emphasis, code) are left to the quick pass, and a
 *    paragraph whose rewrite fails, is cut off, or changes length too much
 *    keeps its text.
 *
 * Both reparse their result and give up (returning the input) if anything
 * but prose would change. Works on any document; it is tuned for notes that
 * were spoken.
 */

import type { DocBlocksHostAiAPI } from '@bendyline/docblocks/host';
import type { MarkdownDocument } from '@bendyline/squisq/markdown';
import { cleanNarrationText, narrationAsMarkdown } from './narration-text.js';
import { rewriteNarration } from './narration-rewrite.js';

type MarkdownModule = typeof import('@bendyline/squisq/markdown');

interface SourceEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface WalkNode {
  readonly type: string;
  readonly children?: readonly WalkNode[];
  readonly value?: string;
  readonly position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Speech-only debris beyond Text from narration's rules. */
const EXTRA_FILLER =
  /(?<![\p{L}\p{N}'’-])(e+r+m+|h+m+m+|m+m+h*)(?![\p{L}\p{N}'’-])[ \t]*[,;:.!?]?[ \t]*/giu;
/** "th- the", "I- I think": a cut-off start right before the word it began. */
const STUTTER = /(?<![\p{L}\p{N}])(\p{L}{1,4})-[ \t]+(?=\1)/giu;
/** Two or three words said twice in a row. */
const REPEATED_PHRASE =
  /(?<![\p{L}\p{N}'’])((?:\p{L}+(?:['’]\p{L}+)?[ \t]+){1,2}\p{L}+(?:['’]\p{L}+)?)(?:,?[ \t]+\1)+(?![\p{L}\p{N}'’])/giu;

/** Clean one run of spoken text, keeping its outer white space. */
export function cleanSpokenText(text: string): string {
  const lead = /^\s*/u.exec(text)?.[0] ?? '';
  const trail = /\s*$/u.exec(text)?.[0] ?? '';
  const inner = text.slice(lead.length, text.length - trail.length);
  if (!inner) return text;
  let cleaned = cleanNarrationText(
    inner
      .replace(EXTRA_FILLER, '')
      .replace(STUTTER, '')
      .replace(/[ \t]{2,}/gu, ' '),
  );
  let previous: string;
  do {
    previous = cleaned;
    cleaned = cleaned.replace(REPEATED_PHRASE, '$1');
  } while (cleaned !== previous);
  // A sentence that began with a filler still begins with a capital.
  if (/^\p{Lu}/u.test(inner) && /^\p{Ll}/u.test(cleaned)) {
    cleaned = cleaned[0]!.toUpperCase() + cleaned.slice(1);
  }
  return cleaned ? `${lead}${cleaned}${trail}` : '';
}

function offsetsOf(node: WalkNode): { start: number; end: number } | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return typeof start === 'number' && typeof end === 'number' && end >= start
    ? { start, end }
    : null;
}

/** Every paragraph in reading order, wherever it sits (lists, quotes). */
function paragraphsOf(node: WalkNode, found: WalkNode[] = []): WalkNode[] {
  if (node.type === 'paragraph') {
    found.push(node);
    return found;
  }
  // Tables, code and HTML hold no prose to clean.
  if (node.type === 'table' || node.type === 'code' || node.type === 'html') return found;
  for (const child of node.children ?? []) paragraphsOf(child, found);
  return found;
}

/** A document's structure without its words: what a cleanup must not change. */
function shapeOf(node: WalkNode): string {
  const children = node.children ?? [];
  const inner = children
    .filter((child) => child.type !== 'text')
    .map(shapeOf)
    .join(',');
  return inner ? `${node.type}(${inner})` : node.type;
}

function applyEdits(source: string, edits: readonly SourceEdit[]): string {
  let output = source;
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }
  return output;
}

function sameStructure(markdown: MarkdownModule, before: string, after: string): boolean {
  const left = markdown.parseMarkdown(before) as unknown as WalkNode;
  const right = markdown.parseMarkdown(after) as unknown as WalkNode;
  return shapeOf(left) === shapeOf(right);
}

export interface QuickCleanupResult {
  readonly output: string;
  /** Paragraphs that changed. */
  readonly changed: number;
  /** The safety check refused the result, so nothing changed. */
  readonly refused: boolean;
}

/** The quick pass: rules only, no AI. */
export async function cleanUpNotesQuickly(source: string): Promise<QuickCleanupResult> {
  const markdown = await import('@bendyline/squisq/markdown');
  const document = markdown.parseMarkdown(source) as unknown as WalkNode;
  const edits: SourceEdit[] = [];
  let changed = 0;
  for (const paragraph of paragraphsOf(document)) {
    const texts = (paragraph.children ?? []).filter((child) => child.type === 'text');
    const before = edits.length;
    for (const text of texts) {
      const at = offsetsOf(text);
      if (!at) continue;
      const original = source.slice(at.start, at.end);
      let cleaned = cleanSpokenText(original);
      // Never empty a paragraph: a line that was only "Um." stays as it was.
      if (
        !cleaned.trim() &&
        texts.length === (paragraph.children ?? []).length &&
        texts.length === 1
      ) {
        cleaned = original;
      }
      if (cleaned !== original) edits.push({ ...at, text: cleaned });
    }
    if (edits.length > before) changed += 1;
  }
  if (edits.length === 0) return { output: source, changed: 0, refused: false };
  const output = applyEdits(source, edits);
  if (!sameStructure(markdown, source, output))
    return { output: source, changed: 0, refused: true };
  return { output, changed, refused: false };
}

/** A paragraph the AI may rewrite: words and line breaks only. */
interface PlainParagraph {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function plainParagraphs(document: MarkdownDocument, source: string): PlainParagraph[] {
  const found: PlainParagraph[] = [];
  for (const paragraph of paragraphsOf(document as unknown as WalkNode)) {
    const children = paragraph.children ?? [];
    if (children.some((child) => child.type !== 'text' && child.type !== 'break')) continue;
    const at = offsetsOf(paragraph);
    if (!at) continue;
    const text = children
      .map((child) => (child.type === 'break' ? '\n' : (child.value ?? '')))
      .join('')
      .trim();
    // A few words are not worth a model call, and a media line is not prose.
    if (text.split(/\s+/).length < 4 || source.slice(at.start, at.end).startsWith('{[')) continue;
    found.push({ ...at, text });
  }
  return found;
}

export interface CleanUpNotesProgress {
  readonly done: number;
  readonly total: number;
}

export interface CleanUpNotesResult {
  readonly output: string;
  /** Paragraphs the quick pass changed. */
  readonly quickChanged: number;
  /** Paragraphs AI rewrote. */
  readonly rewritten: number;
  /** Paragraphs AI was asked about but whose text was kept. */
  readonly kept: number;
  /** A safety check refused a pass's result. */
  readonly refused: boolean;
}

/** A rewrite well outside the paragraph's length dropped or invented something. */
function plausibleRewrite(before: string, after: string): boolean {
  const ratio = after.length / Math.max(1, before.length);
  return ratio >= 0.5 && ratio <= 1.15;
}

/**
 * Clean up a document: the quick pass, then (with `ai`) a rewrite of each
 * plain paragraph. Rejects only when `signal` aborts.
 */
export async function cleanUpNotes(
  source: string,
  options: {
    readonly ai?: Pick<DocBlocksHostAiAPI, 'chat'>;
    readonly signal: AbortSignal;
    readonly onProgress?: (progress: CleanUpNotesProgress) => void;
  },
): Promise<CleanUpNotesResult> {
  const { ai, signal } = options;
  const quick = await cleanUpNotesQuickly(source);
  signal.throwIfAborted();
  if (!ai) {
    return {
      output: quick.output,
      quickChanged: quick.changed,
      rewritten: 0,
      kept: 0,
      refused: quick.refused,
    };
  }
  const markdown = await import('@bendyline/squisq/markdown');
  const base = quick.output;
  const paragraphs = plainParagraphs(markdown.parseMarkdown(base), base);
  const edits: SourceEdit[] = [];
  let kept = 0;
  for (const [index, paragraph] of paragraphs.entries()) {
    signal.throwIfAborted();
    options.onProgress?.({ done: index, total: paragraphs.length });
    try {
      const rewritten = (
        await rewriteNarration(ai, paragraph.text, signal, () => undefined)
      ).trim();
      if (
        rewritten &&
        rewritten !== paragraph.text &&
        plausibleRewrite(paragraph.text, rewritten)
      ) {
        edits.push({
          start: paragraph.start,
          end: paragraph.end,
          text: narrationAsMarkdown(rewritten),
        });
      } else if (rewritten !== paragraph.text) {
        kept += 1;
      }
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      kept += 1;
    }
  }
  options.onProgress?.({ done: paragraphs.length, total: paragraphs.length });
  const output = applyEdits(base, edits);
  if (edits.length > 0 && !sameStructure(markdown, base, output)) {
    return {
      output: base,
      quickChanged: quick.changed,
      rewritten: 0,
      kept: paragraphs.length,
      refused: true,
    };
  }
  return {
    output,
    quickChanged: quick.changed,
    rewritten: edits.length,
    kept,
    refused: quick.refused,
  };
}

/** The paragraphs that differ between two versions, for a before/after preview. */
export function changedParagraphs(
  before: string,
  after: string,
): { readonly before: string; readonly after: string }[] {
  const split = (text: string) => text.split(/\n{2,}/u).map((block) => block.trim());
  const left = split(before);
  const right = split(after);
  const pairs: { before: string; after: string }[] = [];
  if (left.length !== right.length) {
    return before === after ? [] : [{ before: before.trim(), after: after.trim() }];
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) pairs.push({ before: left[index]!, after: right[index]! });
  }
  return pairs;
}
