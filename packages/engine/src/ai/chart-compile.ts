/**
 * A planned chart as Markdown.
 *
 * The block inserted is a Squisq chart heading that draws its data where the
 * data is: a table in the document through `data=#<section id>`, so the
 * numbers are never copied; a data file through `src=` with the summary
 * params that turn its rows into the chart's (`groupBy`, `bucket`, …). The
 * caption follows as the block's body, which page view and Word and PDF
 * exports show under the chart. Every param is the recipe's own, so the
 * block draws exactly the rows its facts were computed from.
 *
 * The dialog's preview cannot resolve a reference on its own, so a chart
 * also has a self-contained form: the same template over its plotted rows,
 * written as a table.
 *
 * A table's section is named by its id. When its heading has no `{#id}`,
 * inserting the chart pins the id the heading text gives it today
 * (`pinSectionEdit`), so renaming the heading later does not break the chart.
 */

import { flattenBlocks, markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown, quoteAttrValue, type MarkdownSourceEdit } from '@bendyline/squisq/markdown';
import type { ChartRecipe } from './chart-candidates.js';
import { plotRecipe } from './chart-facts.js';
import type { PlannedChart } from './chart-plan.js';
import type { DataSource } from './chart-sources.js';
import type { CompiledDiagram } from './diagram-compile.js';
import { bodyLine, cleanLabel, slugId } from './diagram-sanitize.js';
import type { Passage } from './illustrate-passages.js';

const TITLE_CHARACTERS = 70;
const CAPTION_CHARACTERS = 300;

function param(key: string, value: string): string {
  return `${key}=${quoteAttrValue(value)}`;
}

/** The params that make a chart block draw `recipe` from `source`. */
export function chartParams(recipe: ChartRecipe, source: DataSource): string[] {
  const params: string[] = [];
  if (source.kind === 'table') {
    params.push(param('data', `#${source.sectionId}`));
    if (source.position > 1) params.push(param('table', String(source.position)));
  } else {
    params.push(param('src', source.path));
    if (source.sheet) params.push(param('sheet', source.sheet));
    if (source.anchor) params.push(param('anchor', source.anchor));
    if (source.headerRow === false) params.push('headerRow=false');
  }
  // A summary's label is its first column; otherwise name it.
  if (!recipe.groupBy) params.push(param('labelColumn', recipe.label));
  if (recipe.groupBy) params.push(param('groupBy', recipe.groupBy));
  if (recipe.bucket) params.push(param('bucket', recipe.bucket));
  if (recipe.aggregate && recipe.aggregate !== 'sum') {
    params.push(param('aggregate', recipe.aggregate));
  }
  // A count writes its own column; anything else names what it plots.
  if (recipe.aggregate !== 'count') params.push(param('valueColumns', recipe.values.join(',')));
  if (recipe.sort) params.push(param('sort', recipe.sort));
  if (recipe.filter) params.push(param('filter', recipe.filter));
  if (recipe.limit) params.push(param('limit', String(recipe.limit)));
  if (recipe.other) params.push('other=true');
  if (recipe.sample) params.push(param('sample', String(recipe.sample)));
  if (recipe.unit) params.push(param('unit', recipe.unit));
  return params;
}

function escapeCell(text: string): string {
  return text.replace(/\|/gu, '\\|').replace(/\s+/gu, ' ').trim();
}

function markdownTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]) => `| ${cells.map(escapeCell).join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}

export interface CompiledChart extends CompiledDiagram {
  /** The chart over its plotted rows, with no reference to resolve: for previews. */
  readonly preview: string;
}

/** A planned chart as an insertable block, and its preview. */
export function compileChart(
  planned: PlannedChart,
  source: DataSource,
  table: { readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] },
): CompiledChart {
  const recipe = planned.item.candidate.recipe;
  const title =
    cleanLabel(planned.title, TITLE_CHARACTERS) ||
    cleanLabel(planned.item.facts.title, TITLE_CHARACTERS);
  const caption = bodyLine(planned.caption, CAPTION_CHARACTERS);
  const params = chartParams(recipe, source).join(' ');
  const link =
    source.kind === 'file'
      ? `\n\n[${source.path.split('/').pop() ?? source.path}](${source.path})`
      : '';
  const summary = cleanLabel(
    `${title}. ${planned.item.facts.facts.join('; ')}.`,
    CAPTION_CHARACTERS,
  );
  const plotted = plotRecipe(recipe, table.headers, table.rows);
  const previewParams = [
    param('labelColumn', recipe.groupBy ? (plotted.headers[0] ?? recipe.label) : recipe.label),
    ...(recipe.aggregate === 'count' ? [] : [param('valueColumns', recipe.values.join(','))]),
    ...(recipe.unit ? [param('unit', recipe.unit)] : []),
  ].join(' ');
  return {
    kind: 'chart',
    family: 'chart',
    placement: 'sectionEnd',
    title,
    summary,
    mermaidSource: null,
    render: (depth, taken) => {
      const id = slugId('chart', title, new Set(taken));
      const hashes = '#'.repeat(Math.min(Math.max(depth, 1), 6));
      return `${hashes} ${title} {#${id}} {[${recipe.template} ${params}]}\n\n${caption}${link}`;
    },
    preview:
      `## ${title} {[${recipe.template} ${previewParams}]}\n\n` +
      `${markdownTable(plotted.headers, plotted.rows)}\n\n${caption}`,
  };
}

/**
 * The edit that pins a table section's id on its heading (`## Q3 results`
 * becomes `## Q3 results {#q3-results}`), or null when it is pinned already
 * or cannot be found. The id goes before a `{[template]}` tag, where Squisq
 * reads it.
 */
export function pinSectionEdit(markdown: string, source: DataSource): MarkdownSourceEdit | null {
  if (source.pinned) return null;
  let heading;
  try {
    heading = flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks).find(
      (block) => block.id === source.sectionId,
    )?.sourceHeading;
  } catch {
    return null;
  }
  const start = heading?.position?.start.offset;
  const end = heading?.position?.end.offset;
  if (typeof start !== 'number' || typeof end !== 'number') return null;
  const line = markdown.slice(start, end);
  // Setext headings (underlined) have no line end to tag; leave them to `data=` by slug.
  if (!/^#{1,6}\s/u.test(line)) return null;
  const tag = line.indexOf(' {[');
  const at = tag >= 0 ? start + tag : start + line.trimEnd().length;
  return { start: at, end: at, text: ` {#${source.sectionId}}` };
}

/**
 * Where a chart of `source` goes, as a passage for `planInsertions`: the
 * table it draws, or the last block of the section that references the data
 * file. The chart goes at the end of that section. Null when it cannot be
 * found (the document changed).
 */
export function chartAnchor(markdown: string, source: DataSource): Passage | null {
  let block;
  try {
    block = flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks).find(
      (entry) => entry.id === source.sectionId,
    );
  } catch {
    return null;
  }
  const contents = block?.contents ?? [];
  const node =
    source.kind === 'table'
      ? contents.filter((entry) => entry.type === 'table')[source.position - 1]
      : contents[contents.length - 1];
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (!node || typeof start !== 'number' || typeof end !== 'number') return null;
  return {
    id: `chart-${source.id}`,
    index: 0,
    kind: node.type === 'table' ? 'table' : 'paragraph',
    start,
    end,
    text: markdown.slice(start, end),
    plain: '',
    marker: false,
    heading: source.heading,
    section: 0,
    hints: {
      dates: 0,
      numbers: 0,
      ordered: false,
      sequence: 0,
      actors: 0,
      contrast: 0,
      parts: 0,
      numericTable: node.type === 'table',
    },
    score: 0,
  };
}
