/**
 * The Markdown source-editing helpers inserting pictures needs, passed in.
 *
 * Squisq keeps these in `@bendyline/squisq-editor-react` (`sourceEdits.ts`),
 * which also carries the whole editor, so the engine takes them as an
 * argument instead of importing that package. The app passes Squisq's own;
 * so does anything else that has the editor package. When Squisq moves them
 * into `@bendyline/squisq/markdown`, the engine imports them from there and
 * this argument goes away.
 */

import type { MarkdownSourceEdit } from '@bendyline/squisq/markdown';

/** The heading structure around an insertion point (Squisq's `BlockInsertionContext`). */
export interface InsertionContext {
  /** Depth of the section the insertion point belongs to; 0 before any heading. */
  sectionDepth: number;
  /** Depth of the first heading after the insertion point, or null at the end. */
  nextHeadingDepth: number | null;
  /** Deepest heading depth a heading-based block may use here. */
  maxHeadingDepth: number;
}

export interface MarkdownSourceEditing {
  /** Where a block goes for a cursor at `cursorOffset`; `offset` feeds `joinBlockAt`. */
  blockInsertionPoint(
    source: string,
    cursorOffset: number,
    placement: 'afterBlock' | 'sectionEnd',
  ): InsertionContext & { offset: number };
  /** Heading depth for a heading-based block inserted here, or null when nothing fits. */
  headingDepthForInsertion(
    context: InsertionContext,
    options?: { childLevels?: number },
  ): number | null;
  /** The edit that puts `block` at `offset` with one blank line on each side. */
  joinBlockAt(source: string, offset: number, block: string): MarkdownSourceEdit;
  /** Validate and sort edits; null if any is unusable. */
  normalizeSourceEdits(
    source: string,
    edits: readonly MarkdownSourceEdit[],
  ): MarkdownSourceEdit[] | null;
  /** Apply edits that `normalizeSourceEdits` accepts. */
  applySourceEditsToText(source: string, edits: readonly MarkdownSourceEdit[]): string;
}
