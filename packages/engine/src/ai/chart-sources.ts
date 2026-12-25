/**
 * The data in a document that charts can be drawn from: tables written in
 * it, and data files it links (`{[dataTable src=…]}` or a chart's `src`).
 *
 * A table is named by the section that holds it — the id a chart's
 * `data=#id` reference uses — and its position there. Tables in a section a
 * chart template already draws, and tables before the first heading (which
 * no reference can name), are not sources.
 */

import {
  TABLE_FED_TEMPLATES,
  buildChartData,
  flattenBlocks,
  isDataFilePath,
  markdownToDoc,
  resolveTemplateName,
} from '@bendyline/squisq/doc';
import type { Block } from '@bendyline/squisq/schemas';
import {
  extractPlainText,
  parseMarkdown,
  type MarkdownTable,
  type MarkdownTableRow,
} from '@bendyline/squisq/markdown';

/**
 * A chart the document already draws from a source, as what it plots — so
 * a second run does not suggest it again.
 */
export interface DrawnChart {
  /** Pie and donut show parts of a whole, scatter a relation; the rest compare values. */
  readonly kind: 'share' | 'scatter' | 'values';
  /** `labelColumn`, when the block names one. */
  readonly label: string | null;
  /** `valueColumns`; empty draws every number column. */
  readonly values: readonly string[];
  readonly groupBy: string | null;
  readonly aggregate: string | null;
  readonly bucket: string | null;
}

interface SourceBase {
  /** The section holding the data: its block id. */
  readonly sectionId: string;
  readonly heading: string;
  /** The section's heading carries an explicit `{#id}`. */
  readonly pinned: boolean;
  /** The section's own prose, then the document's opening prose, for context. */
  readonly context: string;
  /** Charts anywhere in the document that already draw this source. */
  readonly drawn: readonly DrawnChart[];
}

export interface TableDataSource extends SourceBase {
  readonly kind: 'table';
  /** `table:<section id>`, or `table:<section id>#<n>` for a later table. */
  readonly id: string;
  /** 1-based: which table of the section. */
  readonly position: number;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface FileDataSource extends SourceBase {
  readonly kind: 'file';
  /** `file:<path>`. */
  readonly id: string;
  /** The data file's path, as the reference's `src` writes it. */
  readonly path: string;
  readonly sheet?: string;
  readonly anchor?: string;
  readonly headerRow?: boolean;
}

export type DataSource = TableDataSource | FileDataSource;

/** Rows a written table needs before it is worth charting. */
const MIN_ROWS = 3;
const CONTEXT_CHARACTERS = 600;

function cells(row: MarkdownTableRow | undefined): string[] {
  return (row?.children ?? []).map((cell) => extractPlainText(cell).trim());
}

/** A table's cell text, header row first. */
export function tableCells(table: MarkdownTable): { headers: string[]; rows: string[][] } {
  const [head, ...body] = table.children;
  return { headers: cells(head), rows: body.map(cells) };
}

/** A paragraph that is only links (`[orders.csv](…)`): a pointer, not prose. */
function linksOnly(node: { type: string; children?: unknown[] }): boolean {
  const children = (node.children ?? []) as { type: string; value?: string }[];
  return (
    node.type === 'paragraph' &&
    children.some((child) => child.type === 'link') &&
    children.every(
      (child) => child.type === 'link' || (child.type === 'text' && !child.value?.trim()),
    )
  );
}

function sectionContext(block: Block): string {
  return (block.contents ?? [])
    .filter((node) => (node.type === 'paragraph' || node.type === 'list') && !linksOnly(node))
    .map((node) => extractPlainText(node).replace(/\s+/gu, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, CONTEXT_CHARACTERS);
}

function chartable(headers: readonly string[], rows: readonly (readonly string[])[]): boolean {
  if (rows.length < MIN_ROWS) return false;
  return buildChartData({ headers: [...headers], rows: rows.map((row) => [...row]) }) !== null;
}

function drawnChart(template: string, params: Record<string, string>): DrawnChart {
  const groupBy = params.groupBy?.trim() || null;
  return {
    kind:
      template === 'pieChart' || template === 'donutChart'
        ? 'share'
        : template === 'scatterChart'
          ? 'scatter'
          : 'values',
    label: params.labelColumn?.trim() || null,
    values: (params.valueColumns ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    groupBy,
    aggregate: params.aggregate?.trim() || (groupBy ? 'sum' : null),
    bucket: params.bucket?.trim() || null,
  };
}

/** The source id a chart block reads (`data=#id`, `table=n`, or `src=`), if any. */
function chartSourceId(params: Record<string, string>): string | null {
  const reference = params.data?.trim().replace(/^#/u, '');
  if (reference) {
    const position = Number(params.table ?? '1');
    return position > 1 ? `table:${reference}#${String(position)}` : `table:${reference}`;
  }
  return params.src && isDataFilePath(params.src) ? `file:${params.src}` : null;
}

/** Every table and data file in `markdown` a chart could be drawn from, in document order. */
export function findDataSources(markdown: string): DataSource[] {
  let blocks: Block[];
  try {
    blocks = flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks);
  } catch {
    return [];
  }
  // Charts already in the document, by the source they read.
  const drawn = new Map<string, DrawnChart[]>();
  for (const block of blocks) {
    const template = resolveTemplateName(block.template ?? '');
    if (!TABLE_FED_TEMPLATES.has(template) || template === 'dataTable') continue;
    const params = block.templateOverrides ?? {};
    const id = chartSourceId(params);
    if (!id) continue;
    drawn.set(id, [...(drawn.get(id) ?? []), drawnChart(template, params)]);
  }
  // The document's opening prose often states what its data shows ("Host
  // 10451 was the slowest throughout") while the section that links the file
  // holds only the link: a model shown just the section never sees the point.
  const intro = blocks[0] ? sectionContext(blocks[0]) : '';
  const sources: DataSource[] = [];
  const files = new Set<string>();
  for (const block of blocks) {
    if (!block.sourceHeading || block.accessoryBlock) continue;
    const own = sectionContext(block);
    const section = {
      sectionId: block.id,
      heading: block.title ?? extractPlainText(block.sourceHeading).trim(),
      pinned: Boolean(block.sourceHeading.attributes?.id),
      context: (block === blocks[0] || !intro ? own : [own, intro].filter(Boolean).join(' ')).slice(
        0,
        CONTEXT_CHARACTERS,
      ),
    };
    const base = (id: string): SourceBase => ({ ...section, drawn: drawn.get(id) ?? [] });
    const template = resolveTemplateName(block.template ?? '');
    const params = block.templateOverrides ?? {};
    const src = params.src;
    if (TABLE_FED_TEMPLATES.has(template) && src && isDataFilePath(src)) {
      if (!files.has(src)) {
        files.add(src);
        sources.push({
          ...base(`file:${src}`),
          kind: 'file',
          id: `file:${src}`,
          path: src,
          ...(params.sheet ? { sheet: params.sheet } : {}),
          ...(params.anchor ? { anchor: params.anchor } : {}),
          ...(params.headerRow !== undefined ? { headerRow: params.headerRow !== 'false' } : {}),
        });
      }
      continue;
    }
    // A chart already draws the table under it.
    if (TABLE_FED_TEMPLATES.has(template) && template !== 'dataTable') continue;
    const tables = (block.contents ?? []).filter(
      (node): node is MarkdownTable => node.type === 'table',
    );
    tables.forEach((table, index) => {
      const { headers, rows } = tableCells(table);
      if (!chartable(headers, rows)) return;
      const id = index === 0 ? `table:${block.id}` : `table:${block.id}#${String(index + 1)}`;
      sources.push({
        ...base(id),
        kind: 'table',
        id,
        position: index + 1,
        headers,
        rows,
      });
    });
  }
  return sources;
}

/** True when `markdown` holds a table or data file worth suggesting charts for. */
export function hasChartableData(markdown: string): boolean {
  // Cheap first: no pipe table and no data file, nothing to parse for.
  if (!/^\s*\|.*\|/mu.test(markdown) && !/\bsrc=\S+\.(csv|tsv|xlsx|parquet)\b/iu.test(markdown)) {
    return false;
  }
  return findDataSources(markdown).length > 0;
}

/** Bytes of a file beside the document, as the editor's container reads them. */
export interface DataFileReader {
  readFile(path: string): Promise<ArrayBuffer | null>;
}

/** The most rows of a data file profiled; past it the profile says it used the first rows. */
export const MAX_PROFILED_ROWS = 50_000;

/**
 * Read a data file's rows with Squisq's readers, the ones its previews use.
 * Null when the file is missing or cannot be read.
 */
export async function loadFileSource(
  source: FileDataSource,
  files: DataFileReader,
  maxRows = MAX_PROFILED_ROWS,
): Promise<{ headers: string[]; rows: string[][]; totalRows: number } | null> {
  const bytes = await files.readFile(source.path).catch(() => null);
  if (!bytes) return null;
  const extension = source.path.split('.').pop()?.toLowerCase() ?? '';
  try {
    const { defaultDataReaders } = await import('@bendyline/squisq-formats/data');
    const reader = defaultDataReaders().find((entry) => entry.extensions.includes(extension));
    if (!reader) return null;
    const table = await reader.read(bytes, {
      maxRows,
      ...(source.sheet ? { sheet: source.sheet } : {}),
      ...(source.anchor ? { anchor: source.anchor } : {}),
      ...(source.headerRow !== undefined ? { headerRow: source.headerRow } : {}),
    });
    return { headers: table.headers, rows: table.rows, totalRows: table.totalRows };
  } catch {
    return null;
  }
}

/** Cell text as a table shows it, header row first. */
export interface TableCells {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/**
 * The table a person pointed at, as a source charts can draw: or why it
 * cannot be one.
 */
export type LocatedTable =
  | { readonly status: 'found'; readonly source: TableDataSource }
  | {
      readonly status: 'unavailable';
      readonly reason: 'no-heading' | 'not-chartable' | 'charted-section' | 'not-found';
    };

interface TableEntry {
  readonly cells: TableCells;
  readonly start: number;
  readonly end: number;
  /** The source id it would have, or null before the first heading. */
  readonly id: string | null;
}

/** Every top-level table in `markdown`, in document order, with the source id it would have. */
function tableEntries(markdown: string): TableEntry[] {
  let blocks: Block[];
  try {
    blocks = flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks);
  } catch {
    return [];
  }
  const entries: TableEntry[] = [];
  for (const block of blocks) {
    const named = Boolean(block.sourceHeading) && !block.accessoryBlock;
    const tables = (block.contents ?? []).filter(
      (node): node is MarkdownTable => node.type === 'table',
    );
    tables.forEach((table, index) => {
      const start = table.position?.start.offset;
      const end = table.position?.end.offset;
      if (typeof start !== 'number' || typeof end !== 'number') return;
      entries.push({
        cells: tableCells(table),
        start,
        end,
        id: !named
          ? null
          : index === 0
            ? `table:${block.id}`
            : `table:${block.id}#${String(index + 1)}`,
      });
    });
  }
  return entries.sort((a, b) => a.start - b.start);
}

function resolve(markdown: string, entry: TableEntry | undefined): LocatedTable {
  if (!entry) return { status: 'unavailable', reason: 'not-found' };
  if (entry.id === null) return { status: 'unavailable', reason: 'no-heading' };
  const source = findDataSources(markdown).find(
    (candidate): candidate is TableDataSource =>
      candidate.kind === 'table' && candidate.id === entry.id,
  );
  if (source) return { status: 'found', source };
  const { headers, rows } = entry.cells;
  return {
    status: 'unavailable',
    reason: chartable(headers, rows) ? 'charted-section' : 'not-chartable',
  };
}

/** A cell's text reduced to its letters and digits, so rendering differences do not matter. */
function cellKey(cell: string): string {
  return cell
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** How much of `shown` matches `entry`, 0–1; 0 when their shapes differ. */
function cellMatch(shown: TableCells, entry: TableCells): number {
  if (shown.rows.length !== entry.rows.length || shown.headers.length !== entry.headers.length) {
    return 0;
  }
  const pairs = [
    [shown.headers, entry.headers],
    ...shown.rows.map((row, index) => [row, entry.rows[index] ?? []] as const),
  ];
  let total = 0;
  let same = 0;
  for (const [a, b] of pairs) {
    a.forEach((cell, index) => {
      total++;
      if (cellKey(cell) === cellKey(b[index] ?? '')) same++;
    });
  }
  return total === 0 ? 0 : same / total;
}

/** The least share of cells that must match for a shown table to be a written one. */
const MIN_CELL_MATCH = 0.7;

/**
 * The written table a rendered one shows: the one whose cells match, of the
 * same shape. `ordinal` (which table it is on the page, from 0) breaks a tie
 * between tables that read the same.
 */
export function locateTableByCells(markdown: string, shown: TableCells, ordinal = 0): LocatedTable {
  const entries = tableEntries(markdown);
  let best: { entry: TableEntry; score: number; distance: number } | undefined;
  entries.forEach((entry, index) => {
    const score = cellMatch(shown, entry.cells);
    if (score < MIN_CELL_MATCH) return;
    const distance = Math.abs(index - ordinal);
    if (
      !best ||
      score > best.score + 1e-9 ||
      (Math.abs(score - best.score) <= 1e-9 && distance < best.distance)
    ) {
      best = { entry, score, distance };
    }
  });
  return resolve(markdown, best?.entry);
}

/** The written table that holds character `offset` of `markdown` (a caret in Source view). */
export function locateTableAtOffset(markdown: string, offset: number): LocatedTable {
  return resolve(
    markdown,
    tableEntries(markdown).find((entry) => offset >= entry.start && offset <= entry.end),
  );
}

/** What a person reads when the table they pointed at cannot be charted. */
export function unavailableTableMessage(
  reason: Extract<LocatedTable, { status: 'unavailable' }>['reason'],
): string {
  switch (reason) {
    case 'no-heading':
      return 'Add a heading above this table to analyze it. A chart names the section that holds its data.';
    case 'not-chartable':
      return 'This table has nothing to chart. It needs at least three rows and a column of numbers.';
    case 'charted-section':
      return 'A chart already draws this section’s data. Move the table into a section of its own to analyze it.';
    case 'not-found':
      return 'DocBlocks could not find this table in the document. Switch to Write view and try again.';
  }
}
