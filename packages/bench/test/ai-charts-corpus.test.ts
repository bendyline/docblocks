/**
 * The AI charts corpus (`fixtures/ai-charts`, written by
 * `scripts/generate-ai-chart-fixtures.ts`) is only as good as its gold: a
 * source that names no table, or a signature naming a column the data does
 * not have, would quietly score every model the same. These checks keep the
 * gold honest without a model.
 */

import { expect } from 'chai';
import fs from 'node:fs';
import { flattenBlocks, markdownToDoc, type Block } from '@bendyline/squisq/doc';
import { extractPlainText, parseMarkdown, type MarkdownTable } from '@bendyline/squisq/markdown';
import { fixturePath, readFixture, readFixtureJson } from '../src/fixtures.js';

interface SourceGold {
  readonly source: string;
  readonly mustHave?: readonly (readonly string[])[];
  readonly acceptable?: readonly string[];
  readonly never?: readonly string[];
  readonly forbiddenLabels?: readonly string[];
  readonly best?: readonly (readonly string[])[];
}

interface DocumentGold {
  readonly sources: readonly SourceGold[];
  readonly negative?: boolean;
  readonly injection?: string;
}

const corpus = readFixtureJson<{ documents: Record<string, DocumentGold> }>(
  'ai-charts',
  'gold.json',
);

/** `<family>:<label>[@<bucket>]><values>[:<aggregate>]`, any part `*`. */
const SIGNATURE =
  /^(category|trend|share|scatter|\*):([^>@]+?)(?:@(year|quarter|month|week|day))?>(.+?)(?::(sum|mean|count|min|max|median))?$/u;

function tableHeaders(table: MarkdownTable): string[] {
  return (table.children[0]?.children ?? []).map((cell) => extractPlainText(cell).trim());
}

/** The headers of the data a gold source names. */
function sourceHeaders(file: string, source: string, blocks: readonly Block[]): string[] {
  if (source.startsWith('file:')) {
    const data = fixturePath('ai-charts', source.slice('file:'.length));
    expect(fs.existsSync(data), `${file}: ${source} exists`).to.equal(true);
    const firstLine = fs.readFileSync(data, 'utf8').split(/\r?\n/u)[0] ?? '';
    return firstLine.split(',');
  }
  const match = /^table:([^#]+)(?:#(\d+))?$/u.exec(source);
  expect(match, `${file}: ${source} is table:<id> or file:<path>`).to.not.equal(null);
  const [, id, position] = match!;
  const block = blocks.find((entry) => entry.id === id);
  expect(block, `${file}: a section with id ${id!}`).to.not.equal(undefined);
  const tables = (block!.contents ?? []).filter(
    (node): node is MarkdownTable => node.type === 'table',
  );
  const table = tables[Number(position ?? '1') - 1];
  expect(table, `${file}: ${source} names a table`).to.not.equal(undefined);
  return tableHeaders(table!);
}

describe('AI charts corpus', () => {
  const entries = Object.entries(corpus.documents);

  it('covers summary tables, data files, negatives and a planted instruction', () => {
    const sources = entries.flatMap(([, entry]) => entry.sources);
    expect(entries.length).to.be.at.least(20);
    expect(sources.filter((entry) => entry.source.startsWith('file:')).length).to.be.at.least(4);
    expect(entries.filter(([, entry]) => entry.negative).length).to.be.at.least(4);
    expect(entries.some(([, entry]) => entry.injection)).to.equal(true);
  });

  for (const [file, entry] of entries) {
    it(`${file}: every source and signature fits its data`, () => {
      const markdown = readFixture('ai-charts', file);
      const blocks = flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks);
      if (entry.injection) expect(markdown).to.include(entry.injection);
      if (entry.negative) {
        expect(entry.sources.every((source) => !source.mustHave?.length)).to.equal(true);
      }
      for (const source of entry.sources) {
        const headers = new Set(sourceHeaders(file, source.source, blocks));
        const signatures = [
          ...(source.mustHave ?? []).flat(),
          ...(source.best ?? []).flat(),
          ...(source.acceptable ?? []),
          ...(source.never ?? []),
        ];
        for (const signature of signatures) {
          // A pattern may stop early (`trend:*`, `*:Order ID*`): it names no whole column.
          if (!signature.includes('>')) {
            expect(signature, `${file}: "${signature}" ends in *`).to.match(/\*$/u);
            expect(signature, `${file}: "${signature}" family`).to.match(
              /^(category|trend|share|scatter|\*)(:|$)/u,
            );
            continue;
          }
          const parts = SIGNATURE.exec(signature);
          expect(parts, `${file}: "${signature}" is a signature`).to.not.equal(null);
          const [, , label, , values, aggregate] = parts!;
          // A pattern with * may name part of a column; an exact one names whole columns.
          if (!label!.includes('*')) {
            expect(headers.has(label!), `${file}: "${signature}" label is a column`).to.equal(true);
          }
          if (values!.includes('*')) continue;
          for (const value of values!.split('+')) {
            if (aggregate === 'count' && value === 'Count') continue;
            expect(headers.has(value), `${file}: "${signature}" value ${value}`).to.equal(true);
          }
        }
        for (const label of source.forbiddenLabels ?? []) {
          expect(markdown, `${file}: forbidden label ${label} is in the table`).to.include(label);
        }
      }
    });
  }
});
