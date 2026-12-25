/**
 * A compiled chart, inserted where the dialog inserts it and read back by
 * Squisq the way every view reads it, draws exactly the rows its facts were
 * computed from: a table through its `data=#id` reference, a data file
 * through `src=` and its summary params. The original table is untouched.
 */

import { expect } from 'chai';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  flattenBlocks,
  markdownToDoc,
  resolveDataReferences,
  type DataSourceReader,
} from '@bendyline/squisq/doc';
import { defaultDataReaders } from '@bendyline/squisq-formats/data';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { applySourceEditsToText, normalizeSourceEdits } from '@bendyline/squisq-editor-react';
import { MemoryContentContainer } from '@bendyline/squisq/storage';
import { chartSignature, enumerateCharts } from '../src/ai/chart-candidates.js';
import { chartAnchor, compileChart, pinSectionEdit } from '../src/ai/chart-compile.js';
import { plotRecipe } from '../src/ai/chart-facts.js';
import { chartCandidates, chartMenu, fallbackCharts } from '../src/ai/chart-plan.js';
import { profileTable } from '../src/ai/chart-profile.js';
import { findDataSources, loadFileSource, type DataSource } from '../src/ai/chart-sources.js';
import { planInsertions } from '../src/ai/illustrate-passages.js';
import { squisqSourceEditing } from './helpers/source-editing.js';

const corpus = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../bench/fixtures/ai-charts',
);

function readBytes(relative: string): ArrayBuffer {
  return new Uint8Array(fs.readFileSync(path.join(corpus, relative))).buffer;
}

async function tableOf(source: DataSource) {
  if (source.kind === 'table') {
    return { headers: [...source.headers], rows: source.rows.map((row) => [...row]) };
  }
  const loaded = await loadFileSource(source, { readFile: async (file) => readBytes(file) });
  if (!loaded) throw new Error(`could not read ${source.path}`);
  return loaded;
}

/** Insert the best-scored chart of `sourceId` into `document`, as the dialog would. */
async function insertChart(document: string, sourceId: string, signature?: string) {
  const markdown = fs.readFileSync(path.join(corpus, document), 'utf8');
  const source = findDataSources(markdown).find((entry) => entry.id === sourceId)!;
  const table = await tableOf(source);
  const menu = chartMenu(enumerateCharts(profileTable(table.headers, table.rows)), table, 8);
  const [planned] = signature
    ? fallbackCharts(
        menu.filter((item) => item.candidate.signature === signature),
        1,
      )
    : fallbackCharts(menu, 1);
  const compiled = compileChart(planned!, source, table);
  // The chart goes at the end of the section that holds the data.
  const anchor = chartAnchor(markdown, source)!;
  const plan = planInsertions(
    markdown,
    [{ key: 'chart', passage: anchor, compiled }],
    squisqSourceEditing,
  );
  expect(plan.stale).to.deep.equal([]);
  const pin = pinSectionEdit(markdown, source);
  const edits = normalizeSourceEdits(markdown, [...(pin ? [pin] : []), ...plan.edits]) ?? [];
  const next = applySourceEditsToText(markdown, edits);
  return { markdown, next, source, table, recipe: planned!.item.candidate.recipe, compiled };
}

function chartBlock(markdown: string, template: string) {
  return flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks).find(
    (block) => block.template === template && block.id.startsWith('chart-'),
  );
}

describe('compiled charts, read back by Squisq', () => {
  it('reads a chart whose params hold dollar signs (unit=$K, a sort on a $ column)', async () => {
    const { next, table, recipe } = await insertChart(
      'regional-sales.md',
      'table:q3-results',
      'category:Region>Revenue ($K)',
    );
    expect(recipe.unit).to.equal('$K');
    const block = chartBlock(next, recipe.template)!;
    expect(block, next).to.not.equal(undefined);
    expect(block.templateOverrides?.unit).to.equal('$K');
    expect(block.templateData?.rows).to.deep.equal(
      plotRecipe(recipe, table.headers, table.rows).rows,
    );
  });

  it('draws a referenced table from its own rows, and pins the section id', async () => {
    const { markdown, next, table, recipe, compiled } = await insertChart(
      'regional-sales.md',
      'table:q3-results',
    );
    expect(next).to.include('## Q3 results {#q3-results}');
    expect(next).to.include('data=#q3-results');
    // The table itself is untouched, and its numbers appear once.
    expect(next.match(/\| North/gu)?.length).to.equal(markdown.match(/\| North/gu)?.length);
    const block = chartBlock(next, recipe.template)!;
    expect(block, compiled.render(3, new Set())).to.not.equal(undefined);
    const plotted = plotRecipe(recipe, table.headers, table.rows);
    expect(block.templateData?.headers).to.deep.equal(plotted.headers);
    expect(block.templateData?.rows).to.deep.equal(plotted.rows);
  });

  it('draws a summarized data file from the same rows as its facts', async () => {
    const { next, table, recipe } = await insertChart(
      'online-store.md',
      'file:online-store_files/data/orders.csv',
    );
    expect(recipe.groupBy).to.not.equal(null);
    const container = new MemoryContentContainer();
    await container.writeFile(
      'online-store_files/data/orders.csv',
      readBytes('online-store_files/data/orders.csv'),
    );
    const doc = markdownToDoc(parseMarkdown(next));
    const resolved = await resolveDataReferences(doc, container, {
      readers: defaultDataReaders() as DataSourceReader[],
      maxPreviewRows: 1000,
    });
    const block = flattenBlocks(resolved.doc.blocks).find(
      (entry) => entry.template === recipe.template && entry.id.startsWith('chart-'),
    )!;
    const plotted = plotRecipe(recipe, table.headers, table.rows);
    expect(block.templateData?.headers).to.deep.equal(plotted.headers);
    expect(block.templateData?.rows).to.deep.equal(plotted.rows);
  });

  it('does not suggest a chart again once it is in the document', async () => {
    for (const [document, sourceId] of [
      ['regional-sales.md', 'table:q3-results'],
      ['online-store.md', 'file:online-store_files/data/orders.csv'],
    ] as const) {
      const { next, recipe } = await insertChart(document, sourceId);
      const again = findDataSources(next).find((entry) => entry.id === sourceId)!;
      expect(again.drawn, document).to.have.length(1);
      const signatures = chartCandidates(again, await tableOf(again)).map(
        (candidate) => candidate.signature,
      );
      expect(signatures, document).to.not.include(chartSignature(recipe));
      // The rest of the menu is still offered.
      expect(signatures.length, document).to.be.greaterThan(0);
    }
  });

  it('previews the chart over its plotted rows, with no reference to resolve', async () => {
    const { compiled, recipe } = await insertChart('regional-sales.md', 'table:q3-results');
    const block = flattenBlocks(markdownToDoc(parseMarkdown(compiled.preview)).blocks).find(
      (entry) => entry.template === recipe.template,
    )!;
    expect(block.templateData?.rows?.length).to.be.greaterThan(2);
    expect(compiled.preview).to.not.include('data=');
  });
});
