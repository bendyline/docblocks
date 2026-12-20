/**
 * The table a right-click landed on, for "Analyze table…".
 *
 * In Write view the click lands in a rendered `<table>`; its cells are read
 * as the person sees them and matched to the written table
 * (`locateTableByCells`), with its place on the page breaking a tie between
 * tables that read the same. In Source view the click moved the caret, so
 * the table is the one whose Markdown holds the caret
 * (`locateTableAtOffset`). Preview shows no editable table, so it offers
 * nothing.
 */

import type { EditorContextMenuContext } from '@bendyline/squisq-editor-react';
import {
  locateTableAtOffset,
  locateTableByCells,
  type LocatedTable,
  type TableCells,
} from '@bendyline/docblocks-engine/ai/chart-sources';

/** The part of a Monaco editor this reads: the caret, as an offset into the source. */
export interface CaretSource {
  getModel(): {
    getOffsetAt(position: { lineNumber: number; column: number }): number;
    getLineContent(lineNumber: number): string;
  } | null;
  getPosition(): { lineNumber: number; column: number } | null;
}

/** The editor surface that renders tables in Write view. */
const WRITE_SURFACE = '.squisq-editor-content';

function cellText(cell: Element): string {
  return (cell.textContent ?? '').replace(/\s+/gu, ' ').trim();
}

/** A rendered table's cells, header row first; null when it has no body row. */
export function renderedTableCells(table: Element): TableCells | null {
  const rows = Array.from(table.querySelectorAll('tr'))
    .filter((row) => row.closest('table') === table)
    .map((row) =>
      Array.from(row.children)
        .filter((cell) => cell.tagName === 'TH' || cell.tagName === 'TD')
        .map(cellText),
    )
    .filter((row) => row.length > 0);
  const [headers, ...body] = rows;
  if (!headers || body.length === 0) return null;
  return { headers, rows: body };
}

/** The rendered table a Write-view right-click landed in, or null. */
export function renderedTableAt(target: Element): HTMLTableElement | null {
  const table = target.closest('table');
  return table && table.closest(WRITE_SURFACE) ? table : null;
}

/** True when the Source view caret sits on a line of a Markdown table. */
function caretOnTableRow(editor: CaretSource | null): boolean {
  const position = editor?.getPosition();
  const model = editor?.getModel();
  if (!position || !model) return false;
  return /^\s*\|.*\|\s*$/u.test(model.getLineContent(position.lineNumber));
}

/** True when the right-click landed on a table "Analyze table…" can be offered for. */
export function contextMenuOnTable(
  context: EditorContextMenuContext,
  sourceEditor: CaretSource | null,
): boolean {
  if (context.view === 'raw') return caretOnTableRow(sourceEditor);
  if (context.view !== 'wysiwyg') return false;
  return renderedTableAt(context.target) !== null;
}

/** The written table a right-click pointed at, in `markdown`. */
export function locateContextMenuTable(
  context: EditorContextMenuContext,
  markdown: string,
  sourceEditor: CaretSource | null,
): LocatedTable {
  if (context.view === 'raw') {
    const position = sourceEditor?.getPosition();
    const model = sourceEditor?.getModel();
    if (!position || !model) return { status: 'unavailable', reason: 'not-found' };
    return locateTableAtOffset(markdown, model.getOffsetAt(position));
  }
  const table = renderedTableAt(context.target);
  const cells = table ? renderedTableCells(table) : null;
  if (!table || !cells) return { status: 'unavailable', reason: 'not-found' };
  const surface = table.closest(WRITE_SURFACE);
  const ordinal = surface
    ? Array.from(surface.querySelectorAll('table')).indexOf(table as HTMLTableElement)
    : 0;
  return locateTableByCells(markdown, cells, Math.max(0, ordinal));
}
