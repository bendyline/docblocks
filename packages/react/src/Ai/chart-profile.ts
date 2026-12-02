/**
 * What a table holds, column by column, before any chart is suggested.
 *
 * Charts are suggested by rules over this profile (`chart-candidates.ts`),
 * never by a model reading raw cells: a small model cannot be trusted to
 * tell an id from an amount, or a rate from a total, but a few honest rules
 * can. Each column gets a role — a measure to plot, a category or time to
 * plot it by, an identifier never to plot, or free text — plus its unit, and
 * whether its values may be added up.
 *
 * Numbers are read by Squisq's chart engine (`buildChartData`), so a column
 * this profile calls numeric is one the chart will draw, cell for cell.
 */

import { buildChartData } from '@bendyline/squisq/doc';

export type ColumnRole = 'measure' | 'category' | 'time' | 'identifier' | 'text' | 'empty';

/** How a time column writes its values. */
export type TimeKind = 'date' | 'month' | 'quarter' | 'year' | 'clock';

export interface ColumnProfile {
  readonly index: number;
  readonly header: string;
  /** The header without its unit: "Revenue ($K)" is "Revenue". */
  readonly name: string;
  readonly role: ColumnRole;
  /** Each row's value as the chart engine reads it; null for a cell that is not a number. */
  readonly numbers: readonly (number | null)[];
  /** Cells with anything in them. */
  readonly filled: number;
  /** Distinct non-blank values. */
  readonly distinct: number;
  /** The chart's `unit` for this column: `$K`, `$`, `%`, `°F`, `min`, or ''. */
  readonly unit: string;
  /** A measure whose values add up to a meaningful total (amounts, counts), not rates or levels. */
  readonly additive: boolean;
  readonly time: TimeKind | null;
  /** A code with few values (a status code, a host id): fine to group by, never to plot. */
  readonly code: boolean;
  /** Few whole-number values (a 1–5 score): a measure that can also be counted by value. */
  readonly levels: boolean;
  /** How often each value occurs, for columns with at most 50 distinct values. */
  readonly counts: ReadonlyMap<string, number> | null;
}

export interface TableProfile {
  readonly headers: readonly string[];
  /** Data rows, without any Total row. */
  readonly rows: readonly (readonly string[])[];
  readonly columns: readonly ColumnProfile[];
  /**
   * `summary`: one row per thing, as people write tables to read. `records`:
   * one row per event (an order, a reading), which needs grouping to chart.
   */
  readonly shape: 'summary' | 'records';
  /** The column that names a summary table's rows, or null. */
  readonly labelColumn: number | null;
  /** Labels of the Total rows left out of `rows` (`Total`, `Grand total`). */
  readonly totalLabels: readonly string[];
}

const TOTAL_LABEL = /^(grand\s+)?totals?$|^(sum|overall|all)$/iu;
const IDENTIFIER_HEADER =
  /(^|\s)(id|code|zip|zip code|postcode|postal code|phone|telephone|sku|ref|reference)(\s|$)|#$|\bno\.$/iu;
/** Measures whose values do not add up: rates, levels, averages, durations of single events. */
const NON_ADDITIVE =
  /\b(rate|ratio|average|avg|mean|median|per|percent|percentage|share|growth|score|rating|satisfaction|price|temperature|temp|humidity|latency|wait|duration|minutes|seconds|hours|ms|age|expectancy|index|margin|density|speed)\b|%|°/iu;

const MONTH_WORD =
  '(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\\.?';
const TIME_PATTERNS: readonly (readonly [TimeKind, RegExp])[] = [
  ['date', /^\d{4}-\d{1,2}-\d{1,2}([T\s]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/iu],
  ['date', /^\d{4}\/\d{1,2}\/\d{1,2}$/u],
  ['month', /^\d{4}-\d{1,2}$/u],
  ['month', new RegExp(`^${MONTH_WORD}(\\s+\\d{4})?$`, 'iu')],
  ['date', new RegExp(`^${MONTH_WORD}\\s+\\d{1,2},?\\s+\\d{4}$`, 'iu')],
  ['quarter', /^(q[1-4]([\s-]+\d{4})?|\d{4}[\s-]+q[1-4])$/iu],
  ['year', /^(1[89]|2[01])\d\d$/u],
  ['clock', /^\d{1,2}:\d{2}(\s?[ap]m)?$/iu],
];

/** The share of filled cells a column needs of one kind to count as that kind. */
const KIND_SHARE = 0.8;
/** The chart engine's own threshold for a numeric column. */
const NUMERIC_SHARE = 0.6;

function timeKind(cells: readonly string[]): TimeKind | null {
  const filled = cells.filter(Boolean);
  if (filled.length === 0) return null;
  for (const [kind, pattern] of TIME_PATTERNS) {
    const matches = filled.filter((cell) => pattern.test(cell)).length;
    if (matches >= KIND_SHARE * filled.length) return kind;
  }
  return null;
}

const CURRENCY = '$€£¥₹';
const SCALE_WORDS: Readonly<Record<string, string>> = {
  k: 'K',
  thousand: 'K',
  thousands: 'K',
  m: 'M',
  mn: 'M',
  million: 'M',
  millions: 'M',
  b: 'B',
  bn: 'B',
  billion: 'B',
  billions: 'B',
};

/** The unit a header's trailing parentheses give, and the header without them. */
export function headerUnit(header: string): { name: string; unit: string } {
  const match = /^(.*?)\s*\(([^)]*)\)\s*$/u.exec(header);
  if (!match) return { name: header.trim(), unit: '' };
  const name = match[1]!.trim() || header.trim();
  const inner = match[2]!.trim();
  // A range or a year in parentheses ("(1–5)", "(2026)") is not a unit.
  if (!inner || /^[\d\s.,–-]+$/u.test(inner)) return { name: header.trim(), unit: '' };
  const lower = inner.toLowerCase();
  const currency = CURRENCY.includes(inner[0]!) ? inner[0]! : lower.startsWith('usd') ? '$' : '';
  if (currency) {
    const rest = lower.slice(currency === '$' && lower.startsWith('usd') ? 3 : 1).trim();
    if (!rest) return { name, unit: currency };
    const scale = SCALE_WORDS[rest];
    return { name, unit: scale ? `${currency}${scale}` : currency };
  }
  if (inner === '%' || lower === 'percent') return { name, unit: '%' };
  if (lower === 'minutes' || lower === 'mins') return { name, unit: 'min' };
  const scale = SCALE_WORDS[lower];
  if (scale)
    return { name, unit: scale === 'K' ? 'thousand' : scale === 'M' ? 'million' : 'billion' };
  return { name, unit: inner.length <= 12 ? inner : '' };
}

/** A unit the cells themselves carry, when most of them do: `$4,200` or `45%`. */
function cellUnit(cells: readonly string[]): string {
  const filled = cells.filter(Boolean);
  if (filled.length === 0) return '';
  const share = (test: (cell: string) => boolean) =>
    filled.filter(test).length >= KIND_SHARE * filled.length;
  for (const symbol of CURRENCY) {
    if (share((cell) => cell.replace(/^[(-]/u, '').startsWith(symbol))) return symbol;
  }
  return share((cell) => cell.endsWith('%')) ? '%' : '';
}

/** Each cell of column `index` as the chart engine reads it. */
function engineNumbers(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  index: number,
): (number | null)[] {
  if (rows.length === 0) return [];
  const data = buildChartData(
    { headers: [...headers], rows: rows.map((row) => [...row]) },
    { valueColumns: [String(index)] },
  );
  return data?.series[0]?.values ?? rows.map(() => null);
}

function isWholeNumber(value: number | null): boolean {
  return value !== null && Number.isInteger(value);
}

/** Profile a table. `headers`/`rows` are cell text, as a Markdown table or data file gives them. */
export function profileTable(
  headers: readonly string[],
  sourceRows: readonly (readonly string[])[],
): TableProfile {
  const width = Math.max(headers.length, ...sourceRows.map((row) => row.length));
  const allRows = sourceRows.map((row) =>
    Array.from({ length: width }, (_, index) => (row[index] ?? '').trim()),
  );
  const head = Array.from({ length: width }, (_, index) => (headers[index] ?? '').trim());

  // A Total row restates the others; plotted beside them it dwarfs them.
  const totalLabels: string[] = [];
  const rows = allRows.filter((row) => {
    const label = row.slice(0, 2).find((cell) => TOTAL_LABEL.test(cell));
    if (label) totalLabels.push(label);
    return !label;
  });

  const draft = head.map((header, index) => {
    const cells = rows.map((row) => row[index] ?? '');
    const filledCells = cells.filter(Boolean);
    const distinctValues = new Set(filledCells);
    const numbers = engineNumbers(head, rows, index);
    const numeric = numbers.filter((value) => value !== null).length;
    return {
      index,
      header,
      cells,
      numbers,
      filled: filledCells.length,
      distinct: distinctValues.size,
      numericShare: filledCells.length > 0 ? numeric / filledCells.length : 0,
      time: timeKind(filledCells),
      ...headerUnit(header),
    };
  });

  const repeatedCategory = draft.some(
    (column) =>
      column.numericShare < NUMERIC_SHARE &&
      column.distinct > 0 &&
      column.distinct <= rows.length / 3,
  );
  const shape: TableProfile['shape'] =
    rows.length > 60 || (rows.length >= 30 && repeatedCategory) ? 'records' : 'summary';

  const columns = draft.map((column): ColumnProfile => {
    const { index, header, name, numbers, filled, distinct, cells } = column;
    let role: ColumnRole;
    let code = false;
    const unique = filled > 0 && distinct === filled;
    const integers = numbers.every((value) => value === null || isWholeNumber(value));
    const looksLikeIdentifier =
      IDENTIFIER_HEADER.test(name) ||
      cells.some((cell) => /@|^https?:\/\//u.test(cell)) ||
      (shape === 'records' && column.numericShare >= KIND_SHARE && integers && unique);
    // Years written as values are times; a column headed by a year holds amounts.
    const yearValues =
      column.time === 'year' && column.numericShare >= KIND_SHARE && !/^\d{4}$/u.test(header);
    if (filled === 0) role = 'empty';
    else if (looksLikeIdentifier) {
      role = 'identifier';
      code = distinct <= 25 && filled >= 2 * distinct;
    } else if (column.time && (column.time !== 'year' || yearValues)) role = 'time';
    else if (column.numericShare >= NUMERIC_SHARE) role = 'measure';
    else {
      const averageLength = cells.reduce((sum, cell) => sum + cell.length, 0) / Math.max(1, filled);
      role =
        averageLength > 40 ? 'text' : shape === 'summary' || distinct <= 50 ? 'category' : 'text';
    }
    const unit = role === 'measure' ? headerOrCellUnit(column.unit, cells) : column.unit;
    const counts =
      distinct <= 50
        ? cells.reduce((map, cell) => {
            if (cell) map.set(cell, (map.get(cell) ?? 0) + 1);
            return map;
          }, new Map<string, number>())
        : null;
    return {
      index,
      header,
      name,
      role,
      numbers,
      filled,
      distinct,
      unit,
      additive: role === 'measure' && unit !== '%' && !NON_ADDITIVE.test(header),
      time: role === 'time' ? column.time : null,
      code,
      levels:
        role === 'measure' && integers && distinct >= 2 && distinct <= 10 && rows.length >= 30,
      counts,
    };
  });

  const labelColumn =
    shape === 'summary'
      ? ((
          columns.find((column) => column.role === 'time') ??
          columns.find(
            (column) =>
              (column.role === 'category' || column.role === 'text') &&
              column.distinct === column.filled,
          ) ??
          columns.find((column) => column.role === 'category')
        )?.index ?? null)
      : null;

  return { headers: head, rows, columns, shape, labelColumn, totalLabels };
}

function headerOrCellUnit(fromHeader: string, cells: readonly string[]): string {
  return fromHeader || cellUnit(cells);
}
