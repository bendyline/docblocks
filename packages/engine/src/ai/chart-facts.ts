/**
 * What a chart would show, as facts DocBlocks computes itself.
 *
 * The rows a chart plots come from Squisq's `applyTableQuery` with the
 * chart's own params, the same call its block makes when drawn, so every
 * fact here is true of the picture. The facts feed three things: the menu a
 * model chooses from (each chart with what it shows), the numbers a model's
 * title and caption may use (`numbers`), and a templated title and caption
 * for when the model's wording cannot be used.
 */

import { parseCellNumber } from '@bendyline/squisq/doc';
import { applyTableQuery } from '@bendyline/squisq/table';
import type { ChartCandidate, ChartRecipe } from './chart-candidates.js';
import { correlation } from './chart-candidates.js';

/** Facts that words, not numbers, can misstate ("doubled", "every month", "positive"). */
export interface ChartClaims {
  /** Ratios a "doubled", "twice" or "3×" may describe: end to start, leader to others. */
  readonly ratios: readonly number[];
  /** The series rose (or fell) in every period, so "steadily" or "each month" is true. */
  readonly steady: 'rise' | 'fall' | null;
  /** A scatter's correlation, for "positive" or "higher … higher". */
  readonly correlation: number | null;
}

export interface PlottedSeries {
  readonly name: string;
  readonly values: readonly (number | null)[];
}

export interface ChartFacts {
  readonly labels: readonly string[];
  readonly series: readonly PlottedSeries[];
  /** What the chart shows, a phrase per fact, numbers written as the chart writes them. */
  readonly facts: readonly string[];
  /** Every number a title or caption about this chart may state. */
  readonly numbers: readonly number[];
  /** The numbers it may state as percentages: shares, changes, values in %. */
  readonly percents: readonly number[];
  /** What wording may claim beyond its numbers: multiples, steadiness, a correlation's sign. */
  readonly claims: ChartClaims;
  readonly title: string;
  readonly caption: string;
  /** 0–100, from the size of the chart's main effect. */
  readonly score: number;
}

/** The plotted rows of `recipe` over a table: what its chart block will draw. */
export function plotRecipe(
  recipe: ChartRecipe,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): { headers: string[]; rows: string[][] } {
  const grouped = recipe.groupBy !== null || recipe.limit !== null || recipe.sample !== null;
  const values = recipe.values.filter((value) => recipe.aggregate !== 'count' || value !== 'Count');
  const applied = applyTableQuery(
    headers,
    rows,
    {
      ...(recipe.sort ? { sort: recipe.sort } : {}),
      ...(recipe.filter ? { filter: recipe.filter } : {}),
      ...(grouped
        ? {
            summarize: {
              ...(recipe.groupBy ? { groupBy: recipe.groupBy } : {}),
              ...(recipe.aggregate ? { aggregate: recipe.aggregate } : {}),
              ...(recipe.bucket ? { bucket: recipe.bucket } : {}),
              ...(values.length > 0 && recipe.groupBy ? { valueColumns: values.join(',') } : {}),
              ...(recipe.limit ? { limit: String(recipe.limit) } : {}),
              ...(recipe.other ? { other: 'true' } : {}),
              ...(recipe.sample ? { sample: String(recipe.sample) } : {}),
            },
          }
        : {}),
    },
    { formattedNumbers: true },
  );
  return { headers: applied.headers, rows: applied.rows };
}

/** A measure's name for prose: "Revenue ($K)" → "revenue". */
export function measureNoun(header: string): string {
  const name = header.replace(/\s*\([^)]*\)\s*$/u, '').trim() || header;
  // Keep acronyms and proper names ("GDP per capita").
  return /^[A-Z][a-z]/u.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

/**
 * A ratio the way a careful sentence says it, without false precision:
 * 1.52 → "52% more than", 2.18 → "more than twice", 3.36 → "more than three
 * times", 24.7 → "nearly 25 times". "3.4×" reads as exact and is not.
 */
export function timesPhrase(ratio: number): string {
  if (ratio < 2) return `${String(whole((ratio - 1) * 100))}% more than`;
  const times = (count: number) =>
    count === 2 ? 'twice' : `${count <= 10 ? NUMBER_WORDS[count]! : String(count)} times`;
  const floor = Math.floor(ratio);
  const fraction = ratio - floor;
  if (fraction < 0.05) return times(floor);
  if (fraction > 0.9) return `nearly ${times(floor + 1)}`;
  return `more than ${times(floor)}`;
}

const FRACTIONS: readonly (readonly [number, string])[] = [
  [90, 'nine in ten'],
  [75, 'three-quarters'],
  [200 / 3, 'two-thirds'],
  [50, 'half'],
];

/** A large share in words: 64.2 → "nearly two-thirds", 54 → "more than half"; null below about half. */
export function fractionWords(percent: number): string | null {
  for (const [value, words] of FRACTIONS) {
    if (Math.abs(percent - value) < 0.5) return words;
    if (percent < value && value - percent <= 4) return `nearly ${words}`;
    if (percent > value) return `more than ${words}`;
  }
  return null;
}

/** A large share of `noun`: "nearly two-thirds of revenue", "nearly nine in ten events". */
export function fractionPhrase(percent: number, noun: string): string | null {
  const words = fractionWords(percent);
  if (!words) return null;
  return words.endsWith(' in ten') ? `${words} ${noun}` : `${words} of ${noun}`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function whole(value: number): number {
  return Math.round(value);
}

/** Numbers a reader may see quoted: as stored, and as a scaled unit would show them. */
export function quotable(value: number, unit: string): number[] {
  const scale = /^[$€£¥₹]\s*(k|thousand)/iu.test(unit)
    ? 1e3
    : /^[$€£¥₹]\s*(m|mn|million)/iu.test(unit)
      ? 1e6
      : /^[$€£¥₹]\s*(b|bn|billion)/iu.test(unit)
        ? 1e9
        : 1;
  const shown = value * scale;
  return [value, shown, shown / 1e3, shown / 1e6, shown / 1e9];
}

interface Point {
  readonly label: string;
  readonly value: number;
}

/** A value rounded the way a sentence would say it: three significant figures, at most. */
export function roundForProse(value: number): number {
  const magnitude = Math.abs(value);
  if (Number.isInteger(value) || magnitude >= 100) return Math.round(value);
  return magnitude >= 10 ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100;
}

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** ISO dates the way prose writes them: `2026-06-01` → `Jun 1`, with the year when they differ. */
function proseLabels(labels: readonly string[]): string[] {
  const iso = labels.map((label) => /^(\d{4})-(\d{2})-(\d{2})$/u.exec(label));
  if (iso.some((match) => !match)) return [...labels];
  const years = new Set(iso.map((match) => match![1]));
  return iso.map((match) => {
    const [, year, month, day] = match!;
    const text = `${MONTH_LABELS[Number(month) - 1] ?? month!} ${String(Number(day))}`;
    return years.size > 1 ? `${text}, ${year!}` : text;
  });
}

/**
 * A value as a sentence writes it, exact to three significant figures:
 * `63,400`, `$4.21M` (4,210 in `$K`), `12.5%`, `22.8 °C`. A chart's ticks
 * shorten to `63K`; prose that shortens invites a reader (or a model) to
 * write `63,000`.
 */
export function proseValue(value: number, unit: string): string {
  const trimmed = unit.trim();
  const scaled = /^([$€£¥₹])\s*(k|m|mn|b|bn)$/iu.exec(trimmed);
  const currency = scaled?.[1] ?? (/^[$€£¥₹]$/u.test(trimmed) ? trimmed : '');
  const scale = scaled
    ? ({ k: 1e3, m: 1e6, mn: 1e6, b: 1e9, bn: 1e9 }[scaled[2]!.toLowerCase()] ?? 1)
    : 1;
  const amount = Math.abs(value * scale);
  let text: string;
  if (amount >= 1e9) text = `${String(Number((amount / 1e9).toPrecision(3)))}B`;
  else if (amount >= 1e6) text = `${String(Number((amount / 1e6).toPrecision(3)))}M`;
  else text = roundForProse(amount).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const sign = value < 0 ? '-' : '';
  if (currency) return `${sign}${currency}${text}`;
  if (trimmed === '%') return `${sign}${text}%`;
  return trimmed ? `${sign}${text} ${trimmed}` : `${sign}${text}`;
}

/** R² of a straight line through evenly spaced values: 1 is a steady rise or fall, 0 is noise. */
function lineFit(values: readonly number[]): number {
  const n = values.length;
  if (n < 3) return 0;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / n;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  values.forEach((value, index) => {
    covariance += (index - meanX) * (value - meanY);
    varianceX += (index - meanX) ** 2;
    varianceY += (value - meanY) ** 2;
  });
  return varianceY === 0 ? 0 : (covariance * covariance) / (varianceX * varianceY);
}

/** Months or quarters with no year: a seasonal cycle, where first-to-last change means nothing. */
function isCycle(labels: readonly string[]): boolean {
  return labels.every((label) =>
    /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$|^q[1-4]$/iu.test(label.trim()),
  );
}

const PERIOD_NAME = /^\d{4}$|^q[1-4]\b/iu;

/** A column of scores where higher is better: answers counted per score. */
const RATING_LABEL = /\b(rating|score|satisfaction|stars?|likert)\b/iu;

/** Series named by periods (`2022`, `Q3 2025`): a change from the first to the last. */
function periodSeries(names: readonly string[]): boolean {
  return names.length >= 2 && names.every((name) => PERIOD_NAME.test(name.trim()));
}

const MONTH_NAME = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}$/iu;

/**
 * How a sentence names a period and counts them: "on Jun 1" and "days",
 * "in Q3 2025" and "quarters". Labels are the plotted ones, before prose
 * rewrites ISO dates.
 */
function periodWords(
  bucket: string | null,
  labels: readonly string[],
): { readonly at: (label: string) => string; readonly unit: string; readonly units: string } {
  const all = (pattern: RegExp) => labels.every((label) => pattern.test(label.trim()));
  const kind =
    bucket ??
    (all(/^\d{4}-\d{2}-\d{2}$/u)
      ? 'day'
      : all(/^\d{4}-\d{2}$/u) || all(MONTH_NAME)
        ? 'month'
        : all(/^q[1-4]\b/iu)
          ? 'quarter'
          : all(/^\d{4}$/u)
            ? 'year'
            : 'period');
  const at = (label: string) =>
    kind === 'day' ? `on ${label}` : kind === 'week' ? `in the week of ${label}` : `in ${label}`;
  return { at, unit: kind, units: `${kind}s` };
}

/** Units on a scale with no true zero, where "rose 12%" means nothing: degrees, and percentages (points). */
function intervalUnit(unit: string): boolean {
  return unit.trim() === '%' || /°|\bdeg/iu.test(unit);
}

/**
 * The facts of `candidate` over a table. Null when its chart would have
 * fewer than three points: the rules allowed it on the source rows, but the
 * filter, summary or limit left too little.
 */
export function chartFacts(
  candidate: ChartCandidate,
  table: { readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] },
  options: { readonly rowNoun?: string } = {},
): ChartFacts | null {
  const { recipe } = candidate;
  const plotted = plotRecipe(recipe, table.headers, table.rows);
  const labelIndex = Math.max(0, plotted.headers.indexOf(recipe.label));
  const rawLabels = plotted.rows.map((row) => row[labelIndex] ?? '');
  const labels = proseLabels(rawLabels);
  const series = recipe.values.map((name) => {
    const index = plotted.headers.indexOf(
      recipe.aggregate === 'count' ? (plotted.headers[1] ?? name) : name,
    );
    return { name, values: plotted.rows.map((row) => parseCellNumber(row[index] ?? '')) };
  });
  const first = series[0];
  if (!first || first.values.filter((value) => value !== null).length < 3) return null;

  const unit = recipe.unit;
  const show = (value: number) => proseValue(value, unit);
  const numbers: number[] = [];
  const percents: number[] = [];
  const ratios: number[] = [];
  let steady: ChartClaims['steady'] = null;
  let correlationValue: number | null = null;
  const allow = (...values: number[]) => {
    for (const value of values) numbers.push(...quotable(value, unit));
    if (unit === '%') percents.push(...values);
  };
  const allowPercent = (...values: number[]) => {
    numbers.push(...values);
    percents.push(...values);
  };
  // Labels and headers carry numbers too ("Q1 2025", "Jan 2026", a column
  // headed "2024"): a title or caption may name them.
  for (const text of [...labels, recipe.label, ...recipe.values]) {
    for (const match of text.matchAll(/\d+(?:\.\d+)?/gu)) numbers.push(Number(match[0]));
  }
  const noun =
    recipe.aggregate === 'count'
      ? (options.rowNoun ?? 'rows')
      : `${recipe.aggregate === 'mean' ? 'average ' : ''}${measureNoun(first.name)}`;
  // Only the row a limit rolled up is "Other"; a table's own Other row is data.
  const points: Point[] = labels.flatMap((label, index) => {
    const value = first.values[index];
    const rolledUp = recipe.other && label === 'Other' && index === labels.length - 1;
    return value === null || value === undefined || rolledUp ? [] : [{ label, value }];
  });
  allow(points.length);
  const facts: string[] = [];
  let title: string;
  let caption: string;
  let effect: number;

  if (recipe.family === 'scatter') {
    const r = correlation(
      labels.map((label) => parseCellNumber(label)),
      first.values,
    );
    const rounded = Math.round(r * 100) / 100;
    correlationValue = r;
    numbers.push(rounded, Math.abs(rounded));
    const x = measureNoun(recipe.label);
    const y = measureNoun(first.name);
    const direction = r >= 0 ? 'higher' : 'lower';
    facts.push(`${String(points.length)} points`, `correlation ${String(rounded)}`);
    title = `Higher ${x} goes with ${direction} ${y}`;
    caption = `Across ${String(points.length)} ${options.rowNoun ?? 'rows'}, ${y} tends to be ${direction} where ${x} is higher (correlation ${String(rounded)}).`;
    effect = Math.abs(r);
  } else if (recipe.family === 'trend') {
    const start = points[0]!;
    const end = points[points.length - 1]!;
    const peak = points.reduce((best, point) => (point.value > best.value ? point : best));
    const low = points.reduce((best, point) => (point.value < best.value ? point : best));
    const change = end.value - start.value;
    const interval = intervalUnit(unit);
    if (start.value > 0 && end.value > 0 && !interval)
      ratios.push(end.value / start.value, start.value / end.value);
    // A percent change needs a true zero and a positive start: "rose 178%"
    // from a loss, or "rose 12%" in °C, is arithmetic, not a finding.
    const percent = !interval && start.value > 0 ? (change / start.value) * 100 : null;
    const when = periodWords(recipe.bucket, rawLabels);
    // Profit that went from a loss to a gain: the month it turned is the news.
    const crossing = (start.value < 0 && end.value > 0) || (start.value > 0 && end.value < 0);
    let turned = points.length - 1;
    while (turned > 0 && Math.sign(points[turned - 1]!.value) === Math.sign(end.value)) turned--;
    // Jan to Dec with no year is a cycle: its first and last are neighbours,
    // so only its highs and lows mean anything.
    const cycle = isCycle(points.map((point) => point.label));
    allow(peak.value, low.value, peak.value - low.value);
    if (cycle) {
      facts.push(
        `highest ${peak.label} ${show(peak.value)}`,
        `lowest ${low.label} ${show(low.value)}`,
      );
    } else {
      allow(start.value, end.value, Math.abs(change));
      if (percent !== null) {
        const size = Math.abs(percent);
        allowPercent(whole(size), size);
      }
      facts.push(
        `${start.label} ${show(start.value)}`,
        `${end.label} ${show(end.value)}`,
        `change ${change >= 0 ? '+' : '−'}${show(Math.abs(change))}${
          percent === null
            ? ''
            : ` (${change >= 0 ? '+' : '−'}${String(whole(Math.abs(percent)))}%)`
        }`,
        `peak ${peak.label} ${show(peak.value)}`,
        `low ${low.label} ${show(low.value)}`,
      );
    }
    const steps = points.slice(1).map((point, index) => point.value - points[index]!.value);
    const rises = steps.filter((step) => step > 0).length;
    for (const other of series.slice(1)) {
      const values = labels.flatMap((label, index) => {
        const value = other.values[index];
        return value === null || value === undefined ? [] : [{ label, value }];
      });
      if (values.length < 2) continue;
      const otherNoun = measureNoun(other.name);
      if (cycle) {
        const high = values.reduce((best, point) => (point.value > best.value ? point : best));
        const bottom = values.reduce((best, point) => (point.value < best.value ? point : best));
        allow(high.value, bottom.value);
        facts.push(
          `${otherNoun}: highest ${high.label} ${show(high.value)}, lowest ${bottom.label} ${show(bottom.value)}`,
        );
      } else {
        const from = values[0]!;
        const to = values[values.length - 1]!;
        allow(from.value, to.value, Math.abs(to.value - from.value));
        if (from.value > 0 && !interval) {
          allowPercent(whole(Math.abs(((to.value - from.value) / from.value) * 100)));
        }
        facts.push(
          `${otherNoun}: ${from.label} ${show(from.value)}, ${to.label} ${show(to.value)}`,
        );
      }
    }
    if (!cycle && steps.length > 0 && rises === steps.length) steady = 'rise';
    if (!cycle && steps.length > 0 && rises === 0 && steps.every((step) => step < 0))
      steady = 'fall';
    if (!cycle && rises === steps.length) facts.push(`rises every ${when.unit}`);
    else if (!cycle && rises === 0) facts.push(`falls every ${when.unit}`);
    else if (!cycle && steps.length > 1) {
      facts.push(`rises in ${String(rises)} of ${String(steps.length)} ${when.units}`);
      numbers.push(rises, steps.length);
    }
    if (!cycle && crossing && turned > 0) {
      facts.push(
        `turned ${end.value > 0 ? 'positive' : 'negative'} ${when.at(points[turned]!.label)}`,
      );
    }
    const verb = change >= 0 ? 'rose' : 'fell';
    // How it moved, not just where it started and ended.
    const pattern =
      steps.length < 2
        ? ''
        : rises === steps.length
          ? `, rising every ${when.unit}`
          : rises === 0
            ? `, falling every ${when.unit}`
            : peak !== end && peak !== start
              ? `, peaking at ${show(peak.value)} ${when.at(peak.label)}`
              : `, rising in ${String(rises)} of ${String(steps.length)} ${when.units}`;
    // The size of the move: a percent where one means something, else the
    // difference itself ("2.9 °C", "4.6 points").
    // From the endpoints as the sentence shows them: 22.8 to 25.7 is 2.9.
    const moved = Number(
      Math.abs(roundForProse(end.value) - roundForProse(start.value)).toFixed(2),
    );
    if (!cycle) allow(moved);
    const steadyMove =
      percent !== null ? Math.abs(percent) < 1 : moved < 0.01 * (Math.abs(start.value) || 1);
    const size =
      percent !== null
        ? `${String(whole(Math.abs(percent)))}%`
        : unit.trim() === '%'
          ? `${String(roundForProse(moved))} points`
          : show(moved);
    const span = `from ${show(start.value)} ${when.at(start.label)} to ${show(end.value)} ${when.at(end.label)}`;
    title = cycle
      ? `${capitalized(noun)} peaks in ${peak.label}, at ${show(peak.value)}`
      : crossing && turned > 0
        ? `${capitalized(noun)} turned ${end.value > 0 ? 'positive' : 'negative'} ${when.at(points[turned]!.label)}`
        : steadyMove
          ? `${capitalized(noun)} held steady from ${start.label} to ${end.label}`
          : `${capitalized(noun)} ${verb} ${size} from ${start.label} to ${end.label}`;
    caption = cycle
      ? `${capitalized(noun)} is highest in ${peak.label}, at ${show(peak.value)}, and lowest in ${low.label}, at ${show(low.value)}.`
      : crossing || steadyMove
        ? `${capitalized(noun)} went ${span}${pattern}.`
        : `${capitalized(noun)} ${verb} ${size}, ${span}${pattern}.`;
    const mean = points.reduce((sum, point) => sum + point.value, 0) / points.length;
    // A cycle's swing is its story; a series' is how steadily it moves. The
    // range of noisy daily averages is large and says nothing, so a
    // straight-line fit (R²) and the change from end to end carry the score.
    effect = cycle
      ? Math.min(1, (peak.value - low.value) / (Math.abs(mean) || 1))
      : Math.min(
          1,
          0.6 * lineFit(points.map((point) => point.value)) +
            0.4 * Math.min(1, Math.abs(change) / (Math.abs(mean) || 1)),
        );
  } else {
    const ranked = [...points].sort((a, b) => b.value - a.value);
    const leader = ranked[0]!;
    const second = ranked[1]!;
    const last = ranked[ranked.length - 1]!;
    const additive = recipe.additive;
    const total = points.reduce((sum, point) => sum + point.value, 0);
    allow(leader.value, second.value, last.value, leader.value - second.value);
    // A label that is a number ("200", "4", "10451") reads as a count without
    // its column's name: "Status code 200". In the facts too, or a model
    // cannot tie "Host 10451" in the text to the bar labelled 10451.
    const name = (label: string) =>
      /^\d[\d.,]*$/u.test(label) ? `${capitalized(measureNoun(recipe.label))} ${label}` : label;
    facts.push(
      `highest ${name(leader.label)} ${show(leader.value)}`,
      `next ${name(second.label)} ${show(second.value)}`,
      `lowest ${name(last.label)} ${show(last.value)}`,
    );
    let share: number | null = null;
    // A share of the total means something only when the rows make up a
    // whole (a company's regions); twelve countries' population is a sample.
    if (additive && total > 0 && leader.value > 0 && points.length <= 8) {
      share = (leader.value / total) * 100;
      allow(total);
      allowPercent(whole(share), share, whole((second.value / total) * 100));
      facts.push(`${name(leader.label)} is ${String(whole(share))}% of the total ${show(total)}`);
    } else if (recipe.family === 'share' && unit.trim() === '%' && Math.abs(total - 100) <= 5) {
      // Percentages that already add up to a whole (a browser's share).
      share = leader.value;
      allowPercent(whole(share));
    }
    if (leader.value > 0 && last.value > 0) {
      const ratio = leader.value / last.value;
      ratios.push(ratio, leader.value / second.value);
      numbers.push(Math.round(ratio * 10) / 10, whole(ratio));
      const lead = leader.value / second.value;
      numbers.push(Math.round(lead * 10) / 10, whole(lead));
      if (ratio >= 2)
        facts.push(
          `${name(leader.label)} is ${String(Math.round(ratio * 10) / 10)}× ${name(last.label)}`,
        );
    }
    const top = name(leader.label);
    const spread = last.value > 0 ? leader.value / last.value : null;
    const lead = second.value > 0 ? leader.value / second.value : null;
    // Totals and counts are "the most"; averages, rates and per-head figures
    // are "the highest". A column named for a period (2024) is a total "in"
    // it, with no noun of its own.
    const amount =
      recipe.aggregate === 'count' ||
      recipe.aggregate === 'sum' ||
      (recipe.aggregate === null && additive);
    const period = PERIOD_NAME.test(first.name.trim()) ? first.name.trim() : null;
    const shareNoun = /^(share|percent|percentage|proportion)\b/iu.test(noun);
    const leads = period
      ? `leads in ${period}`
      : amount
        ? `leads on ${noun}`
        : `has the highest ${noun}`;
    const most = period
      ? `had the most in ${period}`
      : amount
        ? `had the most ${noun}`
        : `had the highest ${noun}`;
    // The lowest is a poor yardstick when it is a catch-all row.
    const comparable = !/^(other|others|all other|rest)$/iu.test(last.label.trim());
    const fraction = share !== null ? fractionPhrase(share, noun) : null;
    const percentShare = share !== null ? `${String(whole(share))}%` : '';
    if (lead !== null && lead < 2) allowPercent(whole((lead - 1) * 100));
    // The comparison that makes the point: with the runner-up when the lead
    // is wide (the race), else with the lowest when the spread is (the range).
    title =
      recipe.family === 'share' && share !== null
        ? shareNoun
          ? `${top} has a share of ${fractionWords(share) ?? percentShare}`
          : `${top} makes up ${fraction ?? `${percentShare} of ${noun}`}`
        : fraction
          ? `${top} has ${fraction}`
          : lead !== null && lead >= 2 && !period
            ? `${top} has ${timesPhrase(lead)} the ${noun} of ${name(second.label)}`
            : spread !== null && spread >= 5 && comparable && !period
              ? `${top} has ${timesPhrase(spread)} the ${noun} of ${name(last.label)}`
              : lead !== null && lead >= 1.5
                ? `${top} ${leads} by a wide margin`
                : `${top} ${leads}`;
    // One comparison per caption: a sentence listing three values is a table.
    const contrast =
      lead !== null && lead >= 1.5
        ? `, ${timesPhrase(lead)} ${name(second.label)} at ${show(second.value)}`
        : `, ahead of ${name(second.label)} at ${show(second.value)}`;
    caption =
      recipe.family === 'share' && share !== null
        ? shareNoun
          ? `${top} has a ${show(leader.value)} share${contrast}.`
          : `${top} accounts for ${percentShare} of ${noun} (${show(leader.value)})${contrast}.`
        : `${top} ${most}, ${show(leader.value)}` +
          (share !== null ? ` (${percentShare} of the total)` : '') +
          `${contrast}.`;
    // Answers on a rating scale: how many gave one of the top two scores.
    const scale = points.map((point) => Number(point.label));
    if (
      recipe.aggregate === 'count' &&
      RATING_LABEL.test(recipe.label) &&
      scale.length >= 3 &&
      scale.every((value) => Number.isInteger(value) && value >= 0 && value <= 10) &&
      total > 0
    ) {
      const levels = [...new Set(scale)].sort((a, b) => b - a);
      const topTwo = levels.slice(0, 2);
      const count = points
        .filter((point) => topTwo.includes(Number(point.label)))
        .reduce((sum, point) => sum + point.value, 0);
      const percent = whole((count / total) * 100);
      allowPercent(percent);
      allow(count);
      const pair = `${String(topTwo[1])} or ${String(topTwo[0])}`;
      const measure = measureNoun(recipe.label);
      facts.push(`${String(percent)}% gave ${pair}`);
      title = `${String(percent)}% of ${noun} gave ${measure} a ${pair}`;
      caption = `${String(percent)}% of ${noun} gave ${measure} a ${pair}; ${name(leader.label)} was the most common, with ${show(leader.value)}.`;
    }
    if (series.length > 1) {
      for (const other of series.slice(1)) {
        allow(...other.values.filter((value): value is number => value !== null));
      }
      const names = series.map((entry) => entry.name);
      if (periodSeries(names)) {
        // Columns that are periods (2022, 2023, 2024): which row changed most.
        const lastSeries = series[series.length - 1]!;
        const changes = labels.flatMap((label, index) => {
          const from = first.values[index];
          const to = lastSeries.values[index];
          return from === null ||
            to === null ||
            from === undefined ||
            to === undefined ||
            from === 0
            ? []
            : [{ label, from, to, percent: ((to - from) / Math.abs(from)) * 100 }];
        });
        const firstName = names[0]!;
        const lastName = names[names.length - 1]!;
        const riser = changes.reduce((best, entry) =>
          entry.percent > best.percent ? entry : best,
        );
        const faller = changes.reduce((best, entry) =>
          entry.percent < best.percent ? entry : best,
        );
        for (const entry of [riser, faller]) {
          allow(entry.from, entry.to, Math.abs(entry.to - entry.from));
          allowPercent(whole(Math.abs(entry.percent)));
        }
        const word = (entry: typeof riser) => (entry.percent >= 0 ? 'grew' : 'fell');
        facts.length = 0;
        facts.push(
          `${riser.label} changed most: ${show(riser.from)} in ${firstName} to ${show(riser.to)} in ${lastName} (${riser.percent >= 0 ? '+' : '−'}${String(whole(Math.abs(riser.percent)))}%)`,
        );
        if (faller !== riser) {
          facts.push(
            `${faller.label} changed least: ${show(faller.from)} to ${show(faller.to)} (${faller.percent >= 0 ? '+' : '−'}${String(whole(Math.abs(faller.percent)))}%)`,
          );
        }
        const top = changes.reduce((best, entry) => (entry.to > best.to ? entry : best));
        allow(top.to);
        facts.push(`highest in ${lastName}: ${top.label} ${show(top.to)}`);
        title = `${riser.label} ${word(riser)} fastest from ${firstName} to ${lastName}`;
        caption = `${riser.label} ${word(riser)} from ${show(riser.from)} in ${firstName} to ${show(riser.to)} in ${lastName}, ${riser.percent >= 0 ? 'up' : 'down'} ${String(whole(Math.abs(riser.percent)))}%, more than any other ${measureNoun(recipe.label)}.`;
      } else {
        facts.push(`${String(series.length)} series: ${names.join(', ')}`);
      }
    }
    const values = points.map((point) => point.value);
    const mean = total / values.length;
    const deviation = Math.sqrt(
      values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length,
    );
    effect =
      recipe.family === 'share' && share !== null
        ? share / 100
        : recipe.aggregate === 'mean'
          ? // Averages on a short scale (a 1–5 score) differ little relative to
            // their size; a gap of a quarter of the mean is already large.
            Math.min(1, (leader.value - last.value) / (Math.abs(mean) || 1) / 0.5)
          : Math.min(1, mean !== 0 ? deviation / Math.abs(mean) : 0);
  }

  // An average of an attribute (price by category) is a lookup more often
  // than a finding; totals and counts are what a reader came for.
  const base =
    { category: 50, trend: 55, share: 40, scatter: 35 }[recipe.family] -
    (recipe.aggregate === 'mean' && recipe.family === 'category' ? 8 : 0);
  const weight = recipe.family === 'scatter' ? 55 : 40;
  const penalty = (recipe.limit ? 5 : 0) + (series.length > 1 ? 5 : 0);
  const score = Math.max(0, Math.min(100, Math.round(base + weight * effect - penalty)));
  const claims: ChartClaims = { ratios, steady, correlation: correlationValue };
  return { labels, series, facts, numbers, percents, claims, title, caption, score };
}
