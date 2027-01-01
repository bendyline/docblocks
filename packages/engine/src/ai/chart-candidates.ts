/**
 * Every chart worth considering for a table, by rule.
 *
 * The suggester shows a model a short menu of these and asks which matter
 * and how to say what they show; it never lets the model choose columns or
 * write numbers. So the rules here are where a misleading chart is stopped:
 * an identifier is never plotted, a rate is never added up, a pie is drawn
 * only of parts that make a whole, a line only over time, nothing from fewer
 * than three points or from values that barely differ, and series share an
 * axis only when they share a unit.
 *
 * A candidate is a recipe — the Squisq chart template and the params that
 * choose its rows — and a signature naming it the way the eval corpus does
 * (`packages/bench/fixtures/ai-charts`, see its generator):
 *
 *   <family>:<label>[@<bucket>]><values, sorted, joined by +>[:<aggregate>]
 */

import { quoteViewToken } from '@bendyline/squisq/table';
import type { ColumnProfile, TableProfile } from './chart-profile.js';

export type ChartFamily = 'category' | 'trend' | 'share' | 'scatter';
export type ChartTemplate =
  | 'barChart'
  | 'columnChart'
  | 'lineChart'
  | 'areaChart'
  | 'pieChart'
  | 'donutChart'
  | 'scatterChart';
/** How grouped rows combine; Squisq's `aggregate` param. */
export type ChartAggregate = 'sum' | 'mean' | 'count' | 'min' | 'max' | 'median';
/** How dates group; Squisq's `bucket` param. */
export type ChartBucket = 'year' | 'quarter' | 'month' | 'week' | 'day';

/** What to draw: a template and the params that choose and order its rows. */
export interface ChartRecipe {
  readonly family: ChartFamily;
  readonly template: ChartTemplate;
  /** The label column's header (the x values of a scatter). */
  readonly label: string;
  /** The plotted columns' headers; `Count` for a count. */
  readonly values: readonly string[];
  readonly groupBy: string | null;
  readonly aggregate: ChartAggregate | null;
  readonly bucket: ChartBucket | null;
  /** View-state sort over the plotted rows, as the `sort` param writes it. */
  readonly sort: string | null;
  /** View-state filter over the source rows, as the `filter` param writes it. */
  readonly filter: string | null;
  readonly limit: number | null;
  readonly other: boolean;
  readonly sample: number | null;
  /** The chart's `unit`, from the plotted column. */
  readonly unit: string;
  /** The plotted values add up to a meaningful total (amounts, counts), so shares of it mean something. */
  readonly additive: boolean;
}

export interface ChartCandidate {
  readonly recipe: ChartRecipe;
  readonly signature: string;
  /** 0–100: how much the chart shows, from the size of its main effect. */
  readonly score: number;
}

/** A measure whose levels are ratings, so how many gave each is worth counting. */
const RATING = /\b(rating|score|satisfaction|stars?|grade|level|likert|nps)\b/iu;

/** The fewest points any chart draws. */
const MIN_POINTS = 3;
/** Categories a bar chart shows before it keeps the top ten. */
const MAX_CATEGORIES = 12;
const TOP_CATEGORIES = 10;
/** Distinct groups a records column may have to be grouped by. */
const MAX_GROUPS = 25;
/** Slices a pie or donut may have. */
const SHARE_SLICES = { min: 3, max: 6 } as const;
/** Rows a scatter needs, and how many rows of a large file it samples. */
const SCATTER_ROWS = 8;
/** Rows a scatter needs when the person asked about the table. */
const THOROUGH_SCATTER_ROWS = 5;
const SCATTER_SAMPLE = 300;
/** The weakest correlation worth a scatter. */
const SCATTER_MIN_R = 0.3;
/** Values that vary less than this (coefficient of variation) say nothing as a chart. */
const MIN_VARIATION = 0.1;
/** Periods a trend should have once dates are bucketed. */
const PERIODS = { min: 4, max: 36 } as const;
/** Series one chart shows at most. */
const MAX_SERIES = 4;
/** A column named for a period: `2024`, `Q3 2025`. */
const PERIOD_HEADER = /^\d{4}$|^q[1-4]\b/iu;
/** A column chart keeps its labels readable up to this many, this short. */
const COLUMN_LABELS = { count: 6, length: 12 } as const;

/** The signature the eval corpus names a chart by. */
export function chartSignature(recipe: ChartRecipe): string {
  const bucket = recipe.bucket ? `@${recipe.bucket}` : '';
  const aggregate = recipe.aggregate ? `:${recipe.aggregate}` : '';
  const values = [...recipe.values].sort((a, b) => a.localeCompare(b)).join('+');
  return `${recipe.family}:${recipe.label}${bucket}>${values}${aggregate}`;
}

/** True when `signature` matches `pattern`, a whole signature where `*` matches anything. */
export function signatureMatches(signature: string, pattern: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`, 'u').test(signature);
}

function sortTerm(header: string, direction: 'asc' | 'desc'): string {
  return `${quoteViewToken(header)}${direction === 'desc' ? ':desc' : ''}`;
}

function finite(values: readonly (number | null)[]): number[] {
  return values.filter((value): value is number => value !== null && Number.isFinite(value));
}

/** Coefficient of variation; 0 for fewer than two values or a zero mean. */
function variation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (mean === 0) return values.some((value) => value !== 0) ? 1 : 0;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / Math.abs(mean);
}

/** Pearson correlation over the rows where both are numbers. */
export function correlation(
  xs: readonly (number | null)[],
  ys: readonly (number | null)[],
): number {
  const pairs: [number, number][] = [];
  xs.forEach((x, index) => {
    const y = ys[index];
    if (x !== null && y !== null && y !== undefined) pairs.push([x, y]);
  });
  if (pairs.length < 3) return 0;
  const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / pairs.length;
  const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / pairs.length;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (const [x, y] of pairs) {
    covariance += (x - meanX) * (y - meanY);
    varianceX += (x - meanX) ** 2;
    varianceY += (y - meanY) ** 2;
  }
  return varianceX === 0 || varianceY === 0 ? 0 : covariance / Math.sqrt(varianceX * varianceY);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A sortable position in time for a summary table's label, or null. */
function timeOrder(cell: string): number | null {
  const text = cell.trim().toLowerCase();
  let match = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/u.exec(text);
  if (match) return Number(match[1]) * 400 + Number(match[2]) * 32 + Number(match[3] ?? 0);
  match = /^q([1-4])(?:[\s-]+(\d{4}))?$/u.exec(text);
  if (match) return Number(match[2] ?? 0) * 400 + Number(match[1]) * 96;
  match = /^(\d{4})[\s-]+q([1-4])$/u.exec(text);
  if (match) return Number(match[1]) * 400 + Number(match[2]) * 96;
  match = /^([a-z]+)\.?(?:\s+(\d{1,2}),?)?(?:\s+(\d{4}))?$/u.exec(text);
  if (match) {
    const month = MONTHS.indexOf(match[1]!.slice(0, 3));
    if (month >= 0) return Number(match[3] ?? 0) * 400 + (month + 1) * 32 + Number(match[2] ?? 0);
  }
  match = /^(\d{4})$/u.exec(text);
  if (match) return Number(match[1]) * 400;
  match = /^(\d{1,2}):(\d{2})/u.exec(text);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  return null;
}

function inTimeOrder(cells: readonly string[]): boolean {
  const order = cells.map(timeOrder);
  if (order.some((value) => value === null)) return false;
  return order.every((value, index) => index === 0 || value! >= order[index - 1]!);
}

const DAY_MS = 86_400_000;

/** The finest bucket that gives a records time column a readable number of periods. */
function chooseBucket(
  column: ColumnProfile,
  rows: readonly (readonly string[])[],
): ChartBucket | null {
  if (column.time === 'year') return 'year';
  if (column.time === 'quarter') return 'quarter';
  if (column.time === 'month') return 'month';
  if (column.time !== 'date') return null;
  const days = rows
    .map((row) => Date.parse(`${(row[column.index] ?? '').slice(0, 10)}T00:00:00Z`))
    .filter((value) => Number.isFinite(value));
  if (days.length < MIN_POINTS) return null;
  const span = (Math.max(...days) - Math.min(...days)) / DAY_MS;
  const periods: readonly (readonly [ChartBucket, number])[] = [
    ['day', span + 1],
    ['week', span / 7 + 1],
    ['month', span / 30.44 + 1],
    ['quarter', span / 91.31 + 1],
    ['year', span / 365.25 + 1],
  ];
  return periods.find(([, count]) => count >= PERIODS.min && count <= PERIODS.max)?.[0] ?? null;
}

/** The period an ISO date falls in, as a sortable key; null for anything else. */
function periodKey(cell: string, bucket: ChartBucket): string | null {
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/u.exec(cell.trim());
  if (!match) return null;
  const [, year, month, day] = match;
  switch (bucket) {
    case 'year':
      return year!;
    case 'quarter':
      return `${year!}-Q${String(Math.floor((Number(month) - 1) / 3) + 1)}`;
    case 'month':
      return `${year!}-${month!}`;
    case 'day':
      return day ? `${year!}-${month!}-${day}` : null;
    case 'week': {
      if (!day) return null;
      const time = Date.UTC(Number(year), Number(month) - 1, Number(day));
      const weekday = (new Date(time).getUTCDay() + 6) % 7;
      return new Date(time - weekday * DAY_MS).toISOString().slice(0, 10);
    }
  }
}

/** Rows per period, for the periods that have rows; null when the dates are not ISO. */
function periodCounts(
  column: ColumnProfile,
  rows: readonly (readonly string[])[],
  bucket: ChartBucket,
): number[] | null {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = periodKey(row[column.index] ?? '', bucket);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts.size > 0 ? [...counts.values()] : null;
}

/** Series that may share an axis: one explicit unit, or every header a period (`2022`, `Q3`). */
function seriesGroups(measures: readonly ColumnProfile[]): ColumnProfile[][] {
  const groups: ColumnProfile[][] = [];
  const byUnit = new Map<string, ColumnProfile[]>();
  for (const column of measures) {
    if (!column.unit) continue;
    byUnit.set(column.unit, [...(byUnit.get(column.unit) ?? []), column]);
  }
  for (const group of byUnit.values()) if (group.length >= 2) groups.push(group);
  const periods = measures.filter((column) => !column.unit && timeOrder(column.header) !== null);
  if (periods.length >= 2 && inTimeOrder(periods.map((column) => column.header))) {
    groups.push(periods);
  }
  return groups.map((group) => group.slice(-MAX_SERIES));
}

function base(
  partial: Partial<ChartRecipe> & Pick<ChartRecipe, 'family' | 'template' | 'label' | 'values'>,
): ChartRecipe {
  return {
    groupBy: null,
    aggregate: null,
    bucket: null,
    sort: null,
    filter: null,
    limit: null,
    other: false,
    sample: null,
    unit: '',
    additive: partial.aggregate === 'sum' || partial.aggregate === 'count',
    ...partial,
  };
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function categoryTemplate(labels: readonly string[]): ChartTemplate {
  return labels.length <= COLUMN_LABELS.count &&
    labels.every((label) => label.length <= COLUMN_LABELS.length)
    ? 'columnChart'
    : 'barChart';
}

// ── Summary tables ───────────────────────────────────────────────────

/**
 * How widely to look. The default offers only charts that show something
 * at a glance. `thorough` is for a table the person asked about: a bar
 * chart of values that differ only a little (benchmark scores from 84 to
 * 91), and a scatter of any two measures, are answers there — "they barely
 * differ" is itself a finding — so they are offered, scored by how much
 * they show. The rules that stop a misleading chart still hold.
 */
export interface EnumerateOptions {
  readonly thorough?: boolean;
}

function summaryCandidates(profile: TableProfile, options: EnumerateOptions): ChartCandidate[] {
  const out: ChartCandidate[] = [];
  const labelIndex = profile.labelColumn;
  const measures = profile.columns.filter(
    (column) => column.role === 'measure' && column.index !== labelIndex,
  );
  const label = labelIndex === null ? null : profile.columns[labelIndex]!;
  const labels = label ? profile.rows.map((row) => row[label.index] ?? '') : [];
  const totals = label
    ? profile.totalLabels.map(
        (total) => `${quoteViewToken(label.header)}!=${quoteViewToken(total)}`,
      )
    : [];
  const totalFilter = totals.length > 0 ? totals.join(';') : null;

  const overTime = label?.role === 'time';
  if (label && profile.rows.length >= MIN_POINTS) {
    if (overTime && (label.time === 'clock' || !inTimeOrder(labels))) {
      // Times of day are a schedule, not a series; and a line drawn out of
      // time order would run backwards. Neither gets a chart.
    } else {
      // Columns that are periods (2022, 2023, 2024) chart together; alone,
      // only the latest is news. A bar chart of 2022 is a stale snapshot.
      const periods = measures.filter((measure) => PERIOD_HEADER.test(measure.header.trim()));
      const latest = periods.length >= 2 ? periods[periods.length - 1]! : null;
      for (const measure of measures) {
        if (latest && measure !== latest && periods.includes(measure)) continue;
        const values = finite(measure.numbers);
        // Bars need values that differ; a trend needs a change from end to end
        // or between peaks (a 25% rise can vary little around its mean).
        const change = range(values) / (Math.abs(mean(values)) || 1);
        const differs = options.thorough
          ? range(values) > 0
          : overTime
            ? change >= MIN_VARIATION
            : variation(values) >= MIN_VARIATION;
        if (values.length < MIN_POINTS || !differs) continue;
        const missing = profile.rows
          .filter((_, row) => measure.numbers[row] === null)
          .map(
            (row) => `${quoteViewToken(label.header)}!=${quoteViewToken(row[label.index] ?? '')}`,
          );
        const filter = [...totals, ...missing].join(';') || null;
        if (overTime) {
          out.push({
            recipe: base({
              family: 'trend',
              template: values.length >= PERIODS.min ? 'lineChart' : 'columnChart',
              label: label.header,
              values: [measure.header],
              filter: totalFilter,
              unit: measure.unit,
              additive: measure.additive,
            }),
            signature: '',
            score: clampScore(55 + 40 * Math.min(1, range(values) / (Math.abs(mean(values)) || 1))),
          });
          continue;
        }
        const many = values.length > MAX_CATEGORIES;
        out.push({
          recipe: base({
            family: 'category',
            template: many ? 'barChart' : categoryTemplate(labels),
            label: label.header,
            values: [measure.header],
            sort: sortTerm(measure.header, 'desc'),
            filter,
            limit: many ? TOP_CATEGORIES : null,
            unit: measure.unit,
            additive: measure.additive,
          }),
          signature: '',
          score: clampScore(50 + 40 * Math.min(1, variation(values)) - (many ? 5 : 0)),
        });
        const whole =
          (measure.additive && values.every((value) => value > 0)) ||
          (measure.unit === '%' &&
            Math.abs(values.reduce((sum, value) => sum + value, 0) - 100) <= 5);
        if (
          whole &&
          missing.length === 0 &&
          values.length >= SHARE_SLICES.min &&
          values.length <= SHARE_SLICES.max
        ) {
          const total = values.reduce((sum, value) => sum + value, 0);
          out.push({
            recipe: base({
              family: 'share',
              template: 'donutChart',
              label: label.header,
              values: [measure.header],
              sort: sortTerm(measure.header, 'desc'),
              filter: totalFilter,
              unit: measure.unit,
              additive: measure.additive,
            }),
            signature: '',
            score: clampScore(40 + 40 * (Math.max(...values) / total)),
          });
        }
      }
      for (const group of seriesGroups(measures)) {
        const all = group.flatMap((column) => finite(column.numbers));
        if (all.length < MIN_POINTS * group.length) continue;
        out.push({
          recipe: base({
            family: overTime ? 'trend' : 'category',
            template: overTime ? 'lineChart' : 'columnChart',
            label: label.header,
            values: group.map((column) => column.header),
            filter: totalFilter,
            unit: group[0]!.unit,
            additive: group.every((column) => column.additive),
          }),
          signature: '',
          score: clampScore(50 + 30 * Math.min(1, variation(all))),
        });
      }
    }
  }

  // Rows that are periods are a time series: plotting one series against
  // another throws away the time that orders them.
  if (!overTime) out.push(...scatterCandidates(profile, measures, null, options));
  return out;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

function range(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}

/**
 * Measures computed from two others in every row (revenue = units × price).
 * A scatter of one against its own factor shows only the arithmetic.
 */
function derivedPairs(measures: readonly ColumnProfile[]): Set<string> {
  const pairs = new Set<string>();
  for (const product of measures) {
    for (const [first, a] of measures.entries()) {
      for (const b of measures.slice(first + 1)) {
        if (a === product || b === product) continue;
        let checked = 0;
        let matched = 0;
        product.numbers.forEach((value, row) => {
          const x = a.numbers[row];
          const y = b.numbers[row];
          if (value === null || x === null || y === null || x === undefined || y === undefined) {
            return;
          }
          checked++;
          if (Math.abs(x * y - value) <= 0.01 * Math.max(1, Math.abs(value))) matched++;
        });
        if (checked >= SCATTER_ROWS && matched >= 0.95 * checked) {
          for (const factor of [a, b]) {
            pairs.add(`${String(product.index)}:${String(factor.index)}`);
            pairs.add(`${String(factor.index)}:${String(product.index)}`);
          }
        }
      }
    }
  }
  return pairs;
}

function scatterCandidates(
  profile: TableProfile,
  measures: readonly ColumnProfile[],
  sample: number | null,
  options: EnumerateOptions,
): ChartCandidate[] {
  if (profile.rows.length < (options.thorough ? THOROUGH_SCATTER_ROWS : SCATTER_ROWS)) return [];
  const out: ChartCandidate[] = [];
  const derived = derivedPairs(measures);
  for (let first = 0; first < measures.length; first++) {
    for (let second = first + 1; second < measures.length; second++) {
      const a = measures[first]!;
      const b = measures[second]!;
      if (derived.has(`${String(a.index)}:${String(b.index)}`)) continue;
      const r = correlation(a.numbers, b.numbers);
      if (options.thorough ? r === 0 : Math.abs(r) < SCATTER_MIN_R) continue;
      // An outcome on a few levels (a 1–5 score) reads best up the side.
      const [x, y] = a.levels && !b.levels ? [b, a] : [a, b];
      out.push({
        recipe: base({
          family: 'scatter',
          template: 'scatterChart',
          label: x.header,
          values: [y.header],
          sample: sample !== null && profile.rows.length > sample ? sample : null,
          unit: y.unit,
        }),
        signature: '',
        score: clampScore(35 + 55 * Math.abs(r)),
      });
    }
  }
  return out;
}

// ── Records ──────────────────────────────────────────────────────────

/** True when column `value` holds one value in every row of each `group`. */
function constantWithin(
  rows: readonly (readonly string[])[],
  group: number,
  value: number,
): boolean {
  const seen = new Map<string, string>();
  for (const row of rows) {
    const key = row[group] ?? '';
    const cell = (row[value] ?? '').trim();
    const known = seen.get(key);
    if (known === undefined) seen.set(key, cell);
    else if (known !== cell) return false;
  }
  return true;
}

/**
 * Measures that are a fixed property of some other column — a unit price
 * that is the same on every order of a product. Averaging one by region or
 * month only says which products sold there, weighted by order count: a
 * lookup dressed as a finding, so no mean chart is offered for it.
 */
function lookupMeasures(profile: TableProfile, measures: readonly ColumnProfile[]): Set<number> {
  const keys = profile.columns.filter(
    (column) =>
      (column.role === 'category' || column.role === 'identifier') &&
      column.distinct >= 2 &&
      column.distinct * 2 <= column.filled,
  );
  const out = new Set<number>();
  for (const measure of measures) {
    if (measure.additive) continue;
    if (
      keys.some(
        (key) =>
          key.index !== measure.index && constantWithin(profile.rows, key.index, measure.index),
      )
    )
      out.add(measure.index);
  }
  return out;
}

function recordsCandidates(profile: TableProfile, options: EnumerateOptions): ChartCandidate[] {
  const out: ChartCandidate[] = [];
  const allMeasures = profile.columns.filter((column) => column.role === 'measure');
  const lookups = lookupMeasures(profile, allMeasures);
  // No averages of a lookup; it can still sit on a scatter axis.
  const measures = allMeasures.filter((measure) => !lookups.has(measure.index));
  const countHeader = profile.headers.some((header) => header.toLowerCase() === 'count')
    ? 'Count of rows'
    : 'Count';

  // Group by a category, a code, or a rating with a few whole-number levels
  // (how many gave each score). Other levels — units in an order — count
  // nothing worth a chart.
  const groupable = profile.columns.filter(
    (column) =>
      (column.role === 'category' ||
        (column.role === 'identifier' && column.code) ||
        (column.levels && RATING.test(column.header))) &&
      column.distinct >= MIN_POINTS &&
      column.distinct <= MAX_GROUPS &&
      column.distinct < column.filled,
  );
  for (const group of groupable) {
    const counts = [...(group.counts?.values() ?? [])];
    const countVariation = variation(counts);
    const many = group.distinct > MAX_CATEGORIES;
    const numericLabels = group.role === 'measure' || group.code;
    const labels = [...(group.counts?.keys() ?? [])];
    const template = many ? 'barChart' : categoryTemplate(labels);
    // Levels and codes read in their own order; categories by size.
    const ordered = (value: string) =>
      numericLabels ? sortTerm(group.header, 'asc') : sortTerm(value, 'desc');
    if (countVariation >= MIN_VARIATION) {
      out.push({
        recipe: base({
          family: 'category',
          template,
          label: group.header,
          values: [countHeader],
          groupBy: group.header,
          aggregate: 'count',
          sort: ordered(countHeader),
          limit: many ? TOP_CATEGORIES : null,
          other: many,
        }),
        signature: '',
        score: clampScore(45 + 40 * Math.min(1, countVariation)),
      });
      if (
        group.distinct >= SHARE_SLICES.min &&
        group.distinct <= SHARE_SLICES.max &&
        !group.levels
      ) {
        out.push({
          recipe: base({
            family: 'share',
            template: 'donutChart',
            label: group.header,
            values: [countHeader],
            groupBy: group.header,
            aggregate: 'count',
            sort: sortTerm(countHeader, 'desc'),
          }),
          signature: '',
          score: clampScore(35 + 40 * (Math.max(...counts) / counts.reduce((s, c) => s + c, 0))),
        });
      }
    }
    if (group.levels) continue;
    for (const measure of measures) {
      if (measure.index === group.index) continue;
      const aggregate: ChartAggregate = measure.additive ? 'sum' : 'mean';
      out.push({
        recipe: base({
          family: 'category',
          template,
          label: group.header,
          values: [measure.header],
          groupBy: group.header,
          aggregate,
          sort: numericLabels ? sortTerm(group.header, 'asc') : sortTerm(measure.header, 'desc'),
          limit: many ? TOP_CATEGORIES : null,
          other: many && aggregate === 'sum',
          unit: measure.unit,
          additive: measure.additive,
        }),
        signature: '',
        score: clampScore(50 + 20 * Math.min(1, countVariation) - (many ? 5 : 0)),
      });
      if (
        aggregate === 'sum' &&
        group.distinct >= SHARE_SLICES.min &&
        group.distinct <= SHARE_SLICES.max
      ) {
        out.push({
          recipe: base({
            family: 'share',
            template: 'donutChart',
            label: group.header,
            values: [measure.header],
            groupBy: group.header,
            aggregate: 'sum',
            sort: sortTerm(measure.header, 'desc'),
            unit: measure.unit,
            additive: measure.additive,
          }),
          signature: '',
          score: 45,
        });
      }
    }
  }

  // Over time, by the finest period that still reads.
  for (const time of profile.columns.filter((column) => column.role === 'time')) {
    const bucket = chooseBucket(time, profile.rows);
    if (!bucket) continue;
    // A log written at a fixed rate (a reading an hour) counts the same every
    // period: a flat line that says only how the data was collected.
    const counts = periodCounts(time, profile.rows, bucket);
    if (!counts || variation(counts) >= MIN_VARIATION) {
      out.push({
        recipe: base({
          family: 'trend',
          template: 'lineChart',
          label: time.header,
          values: [countHeader],
          groupBy: time.header,
          aggregate: 'count',
          bucket,
        }),
        signature: '',
        score: clampScore(45 + 40 * Math.min(1, counts ? variation(counts) : 0.25)),
      });
    }
    for (const measure of measures) {
      out.push({
        recipe: base({
          family: 'trend',
          template: 'lineChart',
          label: time.header,
          values: [measure.header],
          groupBy: time.header,
          aggregate: measure.additive ? 'sum' : 'mean',
          bucket,
          unit: measure.unit,
          additive: measure.additive,
        }),
        signature: '',
        score: measure.additive ? 60 : 55,
      });
    }
  }

  out.push(...scatterCandidates(profile, allMeasures, SCATTER_SAMPLE, options));
  return out;
}

/** Every sound chart of a profiled table, best first, each with its signature. */
export function enumerateCharts(
  profile: TableProfile,
  options: EnumerateOptions = {},
): ChartCandidate[] {
  const raw =
    profile.shape === 'records'
      ? recordsCandidates(profile, options)
      : summaryCandidates(profile, options);
  const seen = new Set<string>();
  const out: ChartCandidate[] = [];
  for (const candidate of raw) {
    const signature = chartSignature(candidate.recipe);
    if (seen.has(signature)) continue;
    seen.add(signature);
    out.push({ ...candidate, signature });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * A chart of several measures side by side, by the summary table's label
 * column — the comparison a person asks for by naming the columns ("compare
 * review, writing and diagrams"). Null unless the columns can share an
 * axis: measures with one unit, or none, two to four of them, in a summary
 * table with a label column.
 */
export function seriesCandidate(
  profile: TableProfile,
  headers: readonly string[],
): ChartCandidate | null {
  if (profile.shape !== 'summary' || profile.labelColumn === null) return null;
  const label = profile.columns[profile.labelColumn]!;
  const columns = headers
    .map((header) => profile.columns.find((column) => column.header === header))
    .filter(
      (column): column is ColumnProfile =>
        column !== undefined && column.role === 'measure' && column.index !== label.index,
    );
  if (columns.length < 2 || columns.length > MAX_SERIES) return null;
  if (new Set(columns.map((column) => column.unit)).size > 1) return null;
  if (columns.flatMap((column) => finite(column.numbers)).length < MIN_POINTS * columns.length) {
    return null;
  }
  const overTime = label.role === 'time';
  const totals = profile.totalLabels.map(
    (total) => `${quoteViewToken(label.header)}!=${quoteViewToken(total)}`,
  );
  const recipe = base({
    family: overTime ? 'trend' : 'category',
    template: overTime ? 'lineChart' : 'columnChart',
    label: label.header,
    values: columns.map((column) => column.header),
    filter: totals.length > 0 ? totals.join(';') : null,
    unit: columns[0]!.unit,
    additive: columns.every((column) => column.additive),
  });
  return { recipe, signature: chartSignature(recipe), score: 50 };
}
