/**
 * Passages a diagram could illustrate, and where diagrams go in the source.
 *
 * A passage is a top-level paragraph, list, or table, numbered P1…Pn so a
 * model can refer to it without quoting it. Passages are scored on cues that
 * a picture would help (dates, numbers, ordered steps, actors exchanging
 * messages, contrasts, part-whole wording) so a small model only sees the
 * likeliest few.
 *
 * Insertion is planned against the live source: each passage is re-found,
 * fences go straight after it, and drawings and layouts go at the end of its
 * section at a heading depth that cannot capture what follows.
 */

import {
  extractPlainText,
  parseMarkdown,
  withoutAccessorySectionNodes,
  type MarkdownNode,
  type MarkdownSourceEdit,
} from '@bendyline/squisq/markdown';
import {
  TEMPLATE_METADATA,
  isContainerTemplate,
  isPictureFence,
  parseStandaloneAnnotation,
  resolveTemplateName,
  type ParsedAnnotation,
} from '@bendyline/squisq/doc';
import { findUniqueExcerpt } from './ai-assistant.js';
import { clip } from './diagram-sanitize.js';
import type { CompiledDiagram } from './diagram-compile.js';
import { parseLooseNumber } from './diagram-spec.js';
import type { MarkdownSourceEditing } from './source-editing.js';

export type PassageKind = 'paragraph' | 'list' | 'table';

export interface PassageHints {
  readonly dates: number;
  readonly numbers: number;
  readonly ordered: boolean;
  readonly sequence: number;
  readonly actors: number;
  readonly contrast: number;
  readonly parts: number;
  readonly numericTable: boolean;
}

export interface Passage {
  /** `P1`, `P2`, … in document order. */
  readonly id: string;
  readonly index: number;
  readonly kind: PassageKind;
  /** Source range `[start, end)` when the passage was found. */
  readonly start: number;
  readonly end: number;
  /** Exact source text, used to find the passage again after edits. */
  readonly text: string;
  /**
   * Plain text, for prompts and grounding, with any `{[…]}` markup removed.
   * For a marker it is a short description of the marker instead.
   */
  readonly plain: string;
  /**
   * The block is a standalone `{[…]}` annotation (a narration or media clip,
   * or the start of a template block), not prose.
   */
  readonly marker: boolean;
  /** Text of the heading the passage sits under, or '' before any heading. */
  readonly heading: string;
  /** Which section the passage is in: 0 before the first heading, then one per heading. */
  readonly section: number;
  readonly hints: PassageHints;
  readonly score: number;
}

const MIN_PARAGRAPH_CHARACTERS = 80;
const OUTLINE_PASSAGE_CHARACTERS = 240;
/** Squisq's ASCII art fences; Mermaid and SVG are covered by `isPictureFence`. */
const ASCII_VISUAL_FENCES = new Set(['timeline', 'tree', 'diagram']);

const SEQUENCE_CUES =
  /\b(first|then|next|after|afterwards|finally|step|stage|before|once|followed by|subsequently)\b/giu;
const ACTOR_CUES =
  /\b(sends?|requests?|responds?|replies|returns?|calls?|forwards?|receives?|notifies|queries|asks|confirms)\b/giu;
const CONTRAST_CUES =
  /\b(vs\.?|versus|compared|whereas|unlike|while|pros|cons|advantages?|disadvantages?|trade-?offs?|instead|in common|overlaps?)\b/giu;
const PART_CUES =
  /\b(consists? of|composed of|made up of|includes?|comprises?|types of|kinds of|categories|components|divided into|parts|layers|tiers|quadrants?)\b/giu;
const DATE_CUES =
  /\b(1\d{3}|2\d{3})\b|\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(tember)?|oct(ober)?|nov(ember)?|dec(ember)?)\s+\d{4}\b|\bq[1-4]\s+\d{4}\b/giu;
const NUMBER_CUES = /(?<![\w.])[-−]?\$?\d[\d,]*(?:\.\d+)?\s?(%|k|m|bn|million|billion)?(?![\w])/giu;

/** `{[…]}` markup left in plain text: an annotation or an unknown icon token. */
const ANNOTATION_MARKUP = /\{\[[^\]]*\]\}/gu;

/** Plain text with annotation markup removed and whitespace collapsed. */
function readable(text: string): string {
  return text.replace(ANNOTATION_MARKUP, ' ').replace(/\s+/gu, ' ').trim();
}

/** The file a media annotation names, without its folders. */
function mediaFile(params: Readonly<Record<string, string>>): string {
  const path = params.src ?? params.audio ?? params.video ?? params.media ?? '';
  return path.split(/[\\/]/u).pop()?.trim() ?? '';
}

/** A short description of a standalone annotation, for a person to read. */
export function describeAnnotation({ template, params }: ParsedAnnotation): string {
  const media =
    template ??
    (params.audio !== undefined
      ? 'audio'
      : params.video !== undefined
        ? 'video'
        : params.media !== undefined
          ? 'media'
          : undefined);
  const file = mediaFile(params);
  if (media === 'audio') {
    if (params.anchor === 'document') return 'Narration for the whole document';
    if (/^narration-/iu.test(file)) return 'Narration recording';
    return file ? `Audio clip (${file})` : 'Audio clip';
  }
  if (media === 'video') return file ? `Video clip (${file})` : 'Video clip';
  if (media === 'media') return file ? `Media clip (${file})` : 'Media clip';
  if (template) {
    const label = TEMPLATE_METADATA[resolveTemplateName(template)]?.label ?? template;
    return `Start of a ${label} block`;
  }
  return 'Block settings';
}

function count(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

function isNumericTable(node: MarkdownNode): boolean {
  if (node.type !== 'table') return false;
  const rows = node.children.slice(1);
  if (rows.length < 2) return false;
  const width = Math.max(...rows.map((row) => row.children.length));
  for (let column = 1; column < width; column++) {
    const cells = rows.map((row) =>
      extractPlainText(row.children[column] ?? { type: 'text', value: '' }),
    );
    const numeric = cells.filter((cell) => parseLooseNumber(cell.trim()) !== null).length;
    if (numeric >= 0.6 * cells.length) return true;
  }
  return false;
}

function hintsFor(node: MarkdownNode, plain: string): PassageHints {
  const dates = count(plain, DATE_CUES);
  const numbers = Math.max(0, count(plain, NUMBER_CUES) - count(plain, /\b(1\d{3}|2\d{3})\b/gu));
  return {
    dates,
    numbers,
    ordered: node.type === 'list' && node.ordered,
    sequence: count(plain, SEQUENCE_CUES),
    actors: count(plain, ACTOR_CUES),
    contrast: count(plain, CONTRAST_CUES),
    parts: count(plain, PART_CUES),
    numericTable: isNumericTable(node),
  };
}

function scoreOf(hints: PassageHints): number {
  return (
    (hints.dates >= 2 ? 3 : 0) +
    (hints.numbers >= 2 ? 2 : 0) +
    (hints.ordered ? 2 : 0) +
    Math.min(hints.sequence, 3) +
    Math.min(hints.actors, 3) +
    Math.min(hints.contrast, 2) +
    Math.min(hints.parts, 2) +
    (hints.numericTable ? 4 : 0)
  );
}

/** True for a block that is already a picture: a visual fence, an image, or embedded media. */
function isVisual(node: MarkdownNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'code') {
    return isPictureFence(node) || ASCII_VISUAL_FENCES.has((node.lang ?? '').trim().toLowerCase());
  }
  if (node.type === 'htmlBlock') return /<(img|video|svg|figure)\b/iu.test(node.rawHtml);
  if (node.type === 'paragraph') {
    return (
      node.children.length > 0 &&
      node.children.every(
        (child) => child.type === 'image' || (child.type === 'text' && !child.value.trim()),
      )
    );
  }
  return false;
}

/** A heading laid out by a template: a slide, a chart, or a drawing or layout. */
function isTemplatedHeading(node: MarkdownNode): boolean {
  return (
    node.type === 'heading' &&
    (Boolean(node.templateAnnotation?.template) ||
      isContainerTemplate(node.templateAnnotation?.template))
  );
}

/**
 * For each top-level node, whether the stretch of the document it sits in —
 * from one plain heading to the next — already shows a picture: a visual
 * fence, an image, embedded media, or a templated block such as a drawing
 * Illustrate inserted at the end of the section.
 */
function illustratedStretches(children: readonly MarkdownNode[]): boolean[] {
  const stretchOf: number[] = [];
  const pictured = new Set<number>();
  let stretch = 0;
  children.forEach((node) => {
    if (node.type === 'heading' && !isTemplatedHeading(node)) stretch++;
    stretchOf.push(stretch);
    if (isVisual(node) || isTemplatedHeading(node)) pictured.add(stretch);
  });
  return stretchOf.map((index) => pictured.has(index));
}

/**
 * Every passage in `source`, in document order. By default only passages
 * worth offering the planner: long enough to draw from, with no picture after
 * them already. `everyBlock` keeps every paragraph, list and table outside a
 * template, for a person choosing where their own picture goes.
 * `skipIllustratedSections` also leaves out every passage of a section that
 * already shows a picture, so illustrating a document again adds none twice.
 */
export function segmentPassages(
  source: string,
  options: { readonly everyBlock?: boolean; readonly skipIllustratedSections?: boolean } = {},
): Passage[] {
  const every = options.everyBlock === true;
  let children: MarkdownNode[];
  try {
    // Slide summaries and study cards kept in the document are not passages.
    children = withoutAccessorySectionNodes(parseMarkdown(source).children);
  } catch {
    return [];
  }
  const illustrated = options.skipIllustratedSections ? illustratedStretches(children) : null;
  const passages: Passage[] = [];
  let heading = '';
  let section = 0;
  let templated = false;
  children.forEach((node, position) => {
    if (node.type === 'heading') {
      heading = readable(extractPlainText(node));
      section++;
      // Slides, charts, and the children of drawings and layouts are already
      // laid out by their template; leave them alone.
      templated = isTemplatedHeading(node);
      return;
    }
    if (templated || illustrated?.[position]) return;
    if (node.type !== 'paragraph' && node.type !== 'list' && node.type !== 'table') return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (typeof start !== 'number' || typeof end !== 'number') return;
    if (isVisual(node)) return;
    // A standalone `{[…]}` paragraph is a narration or media clip, or the
    // start of a template block: nothing to draw from, so the planner never
    // sees it, and a person choosing a place sees what it is, not its markup.
    const annotation = node.type === 'paragraph' ? parseStandaloneAnnotation(node) : null;
    if (annotation && !every) return;
    const plain = annotation ? describeAnnotation(annotation) : readable(extractPlainText(node));
    if (!plain) return;
    if (!every) {
      if (isVisual(children[position + 1])) return;
      if (node.type === 'paragraph' && plain.length < MIN_PARAGRAPH_CHARACTERS) return;
      if (node.type === 'list' && node.children.length < 2) return;
    }
    const hints = hintsFor(node, plain);
    passages.push({
      id: `P${String(passages.length + 1)}`,
      index: passages.length,
      kind: node.type,
      start,
      end,
      text: source.slice(start, end),
      plain,
      marker: annotation !== null,
      heading,
      section,
      hints,
      score: scoreOf(hints),
    });
  });
  return passages;
}

/** Clip to a sentence boundary when one falls in the last third. */
/** How many sections of `source` already show a picture (see {@link illustratedStretches}). */
export function illustratedSectionCount(source: string): number {
  let children: MarkdownNode[];
  try {
    children = withoutAccessorySectionNodes(parseMarkdown(source).children);
  } catch {
    return 0;
  }
  const stretches = illustratedStretches(children);
  let stretch = 0;
  const pictured = new Set<number>();
  children.forEach((node, position) => {
    if (node.type === 'heading' && !isTemplatedHeading(node)) stretch++;
    if (stretches[position]) pictured.add(stretch);
  });
  return pictured.size;
}

/** Words in the paragraphs, lists and tables of `source`: what is read, not headings or code. */
export function proseWordCount(source: string): number {
  return segmentPassages(source, { everyBlock: true })
    .filter((passage) => !passage.marker)
    .reduce((total, passage) => total + passage.plain.split(/\s+/u).filter(Boolean).length, 0);
}

export function clipPassage(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  return stop >= max * 0.66 ? head.slice(0, stop + 1) : clip(text, max);
}

export interface Shortlist {
  /** The passages shown to the planner, each with the excerpt it sees. */
  readonly entries: readonly { readonly passage: Passage; readonly excerpt: string }[];
  /** `outline` when nothing scored and every passage is shown, clipped short. */
  readonly mode: 'shortlist' | 'outline';
}

/** How many candidate passages one planning call shows the model. */
export const SHORTLIST_PASSAGES = 8;

/**
 * Passages grouped for planning, whole sections at a time, so that no group
 * holds more candidates (passages with a cue) than one planning call shows. A
 * document with few candidates is one group, planned as Illustrate plans it;
 * a long one gets a group per stretch of sections of about equal size, so its
 * later sections are considered too instead of losing to the first eight.
 */
export function planningWindows(
  passages: readonly Passage[],
  size = SHORTLIST_PASSAGES,
): Passage[][] {
  const candidates = passages.filter((passage) => passage.score > 0).length;
  if (candidates <= size) return passages.length > 0 ? [[...passages]] : [];
  const target = Math.ceil(candidates / Math.ceil(candidates / size));
  const sections: Passage[][] = [];
  for (const passage of passages) {
    const last = sections.at(-1);
    if (last && last[0]!.section === passage.section) last.push(passage);
    else sections.push([passage]);
  }
  const windows: Passage[][] = [];
  let current: Passage[] = [];
  let count = 0;
  for (const section of sections) {
    const cues = section.filter((passage) => passage.score > 0).length;
    if (count > 0 && count + cues > target) {
      windows.push(current);
      current = [];
      count = 0;
    }
    current.push(...section);
    count += cues;
  }
  if (current.length > 0) windows.push(current);
  return windows.filter((window) => window.some((passage) => passage.score > 0));
}

/** The likeliest passages, in document order, within `budgetCharacters`. */
export function shortlistPassages(
  passages: readonly Passage[],
  budgetCharacters: number,
  maxPassages = SHORTLIST_PASSAGES,
): Shortlist {
  const scored = passages
    .filter((passage) => passage.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, maxPassages)
    .sort((a, b) => a.index - b.index);
  if (scored.length > 0) {
    const each = Math.max(OUTLINE_PASSAGE_CHARACTERS, Math.floor(budgetCharacters / scored.length));
    return {
      mode: 'shortlist',
      entries: scored.map((passage) => ({ passage, excerpt: clipPassage(passage.plain, each) })),
    };
  }
  const entries: { passage: Passage; excerpt: string }[] = [];
  let used = 0;
  for (const passage of passages) {
    const excerpt = clipPassage(passage.plain, OUTLINE_PASSAGE_CHARACTERS);
    if (used + excerpt.length > budgetCharacters) break;
    used += excerpt.length;
    entries.push({ passage, excerpt });
  }
  return { mode: 'outline', entries };
}

/** The passage's current range in `source`, or null when it changed or repeats. */
export function locatePassage(
  source: string,
  passage: Passage,
): { readonly start: number; readonly end: number } | null {
  if (source.slice(passage.start, passage.end) === passage.text) {
    return { start: passage.start, end: passage.end };
  }
  return findUniqueExcerpt(source, passage.text);
}

export { documentTitle } from './document-title.js';

/** Every `{#id}` already used in `markdown`. */
export function idsIn(markdown: string): Set<string> {
  return new Set([...markdown.matchAll(/\{#([A-Za-z0-9][\w-]*)/gu)].map((match) => match[1] ?? ''));
}

/** What `planInsertions` needs of an item: where it goes, and its Markdown. */
export type InsertableBlock = Pick<CompiledDiagram, 'placement' | 'render'>;

export interface PendingInsertion<Block extends InsertableBlock = CompiledDiagram> {
  /** Caller's key for this item, echoed back in `stale` / `unplaceable`. */
  readonly key: string;
  readonly passage: Passage;
  /** What goes in, and where: a diagram, a chart, or any block that renders itself. */
  readonly compiled: Block;
}

export interface InsertionPlan {
  /** Edits for `applySourceEdits`; empty when nothing could be placed. */
  readonly edits: readonly MarkdownSourceEdit[];
  /** The source after the edits. */
  readonly next: string;
  /** Items whose passage changed or can no longer be found uniquely. */
  readonly stale: readonly string[];
  /** Items with no heading depth that would not capture what follows. */
  readonly unplaceable: readonly string[];
}

/**
 * Plan the edits that put every placeable item into `source` at once.
 * `editing` is Squisq's source-editing helpers (see `source-editing.ts`).
 */
export function planInsertions(
  source: string,
  items: readonly PendingInsertion<InsertableBlock>[],
  editing: MarkdownSourceEditing,
): InsertionPlan {
  const {
    applySourceEditsToText,
    blockInsertionPoint,
    headingDepthForInsertion,
    joinBlockAt,
    normalizeSourceEdits,
  } = editing;
  const stale: string[] = [];
  const unplaceable: string[] = [];
  const groups = new Map<
    string,
    { offset: number; members: { item: PendingInsertion<InsertableBlock>; depth: number }[] }
  >();
  for (const item of items) {
    const located = locatePassage(source, item.passage);
    if (!located) {
      stale.push(item.key);
      continue;
    }
    let offset = located.end;
    let depth = 2;
    if (item.compiled.placement === 'sectionEnd') {
      const point = blockInsertionPoint(source, located.start, 'sectionEnd');
      const fitted = headingDepthForInsertion(point, { childLevels: 1 });
      if (fitted === null) {
        unplaceable.push(item.key);
        continue;
      }
      offset = point.offset;
      depth = fitted;
    }
    // Items whose insertion points share a run of blank lines go in one edit.
    const range = joinBlockAt(source, offset, 'x');
    const groupKey = `${String(range.start)}:${String(range.end)}`;
    const group = groups.get(groupKey) ?? { offset, members: [] };
    group.members.push({ item, depth });
    groups.set(groupKey, group);
  }
  const taken = idsIn(source);
  const edits: MarkdownSourceEdit[] = [];
  for (const group of groups.values()) {
    // A fence after a heading block would become part of it, so fences first.
    const ordered = [...group.members].sort(
      (a, b) =>
        Number(a.item.compiled.placement === 'sectionEnd') -
          Number(b.item.compiled.placement === 'sectionEnd') ||
        a.item.passage.index - b.item.passage.index,
    );
    const blocks = ordered.map(({ item, depth }) => {
      const markdown = item.compiled.render(depth, taken);
      for (const id of idsIn(markdown)) taken.add(id);
      return markdown;
    });
    edits.push(joinBlockAt(source, group.offset, blocks.join('\n\n')));
  }
  const normalized = normalizeSourceEdits(source, edits) ?? [];
  return {
    edits: normalized,
    next: normalized.length > 0 ? applySourceEditsToText(source, normalized) : source,
    stale,
    unplaceable,
  };
}
