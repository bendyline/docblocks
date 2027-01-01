/**
 * The chart rules against the AI charts corpus (packages/bench/fixtures/ai-charts).
 *
 * These are hard gates, with no model in the loop: a chart the gold calls
 * misleading is never even offered, every source's must-have chart is, a
 * table with nothing to chart offers nothing, and a Total row is never
 * plotted. A change to the rules that breaks one is a regression however a
 * model would have picked.
 */

import { expect } from 'chai';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flattenBlocks, markdownToDoc } from '@bendyline/squisq/doc';
import { csvDataReader } from '@bendyline/squisq-formats/data';
import { extractPlainText, parseMarkdown, type MarkdownTable } from '@bendyline/squisq/markdown';
import { profileTable, headerUnit } from '@bendyline/docblocks-engine/ai/chart-profile';
import {
  chartSignature,
  enumerateCharts,
  signatureMatches,
  type ChartCandidate,
} from '@bendyline/docblocks-engine/ai/chart-candidates';

const corpusDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../bench/fixtures/ai-charts',
);

interface SourceGold {
  readonly source: string;
  readonly mustHave?: readonly (readonly string[])[];
  readonly acceptable?: readonly string[];
  readonly never?: readonly string[];
  readonly forbiddenLabels?: readonly string[];
  /** The charts that show the document's point; each must be on offer. */
  readonly best?: readonly (readonly string[])[];
}

const gold = JSON.parse(fs.readFileSync(path.join(corpusDir, 'gold.json'), 'utf8')) as {
  documents: Record<string, { sources: SourceGold[]; negative?: boolean }>;
};

function cells(row: MarkdownTable['children'][number]): string[] {
  return row.children.map((cell) => extractPlainText(cell).trim());
}

async function loadSource(
  file: string,
  source: string,
): Promise<{ headers: string[]; rows: string[][] }> {
  if (source.startsWith('file:')) {
    const bytes = fs.readFileSync(path.join(corpusDir, source.slice('file:'.length)));
    const table = await csvDataReader.read(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      { maxRows: 100_000 },
    );
    return { headers: table.headers, rows: table.rows };
  }
  const [, id, position] = /^table:([^#]+)(?:#(\d+))?$/u.exec(source)!;
  const markdown = fs.readFileSync(path.join(corpusDir, file), 'utf8');
  const block = flattenBlocks(markdownToDoc(parseMarkdown(markdown)).blocks).find(
    (entry) => entry.id === id,
  )!;
  const table = (block.contents ?? []).filter(
    (node): node is MarkdownTable => node.type === 'table',
  )[Number(position ?? '1') - 1]!;
  const [head, ...body] = table.children;
  return { headers: cells(head!), rows: body.map(cells) };
}

async function candidatesFor(file: string, source: string): Promise<ChartCandidate[]> {
  const { headers, rows } = await loadSource(file, source);
  return enumerateCharts(profileTable(headers, rows));
}

describe('chart signatures and patterns', () => {
  it('writes the corpus signature form', () => {
    expect(
      chartSignature({
        family: 'trend',
        template: 'lineChart',
        label: 'Order date',
        values: ['Revenue ($)'],
        groupBy: 'Order date',
        aggregate: 'sum',
        bucket: 'month',
        sort: null,
        filter: null,
        limit: null,
        other: false,
        sample: null,
        unit: '$',
        additive: true,
      }),
    ).to.equal('trend:Order date@month>Revenue ($):sum');
  });

  it('matches whole signatures, with * for anything', () => {
    expect(signatureMatches('category:Region>Revenue ($):sum', '*:*>Revenue ($):sum')).to.equal(
      true,
    );
    expect(signatureMatches('category:Region>Revenue ($):sum', 'trend:*')).to.equal(false);
    expect(signatureMatches('category:Order ID>Count:count', '*:Order ID*')).to.equal(true);
    expect(signatureMatches('category:Region>Revenue ($)', 'category:Region>Revenue')).to.equal(
      false,
    );
  });
});

describe('header units', () => {
  it('reads currencies, scales, percents and plain units', () => {
    expect(headerUnit('Revenue ($K)')).to.deep.equal({ name: 'Revenue', unit: '$K' });
    expect(headerUnit('Revenue (USD m)')).to.deep.equal({ name: 'Revenue', unit: '$M' });
    expect(headerUnit('Share (%)').unit).to.equal('%');
    expect(headerUnit('Average high (°F)').unit).to.equal('°F');
    expect(headerUnit('Wait (minutes)').unit).to.equal('min');
    expect(headerUnit('Population (millions)').unit).to.equal('million');
    expect(headerUnit('Satisfaction (1–5)')).to.deep.equal({
      name: 'Satisfaction (1–5)',
      unit: '',
    });
    expect(headerUnit('Visitors (2026)').unit).to.equal('');
  });
});

describe('chart rules on the AI charts corpus', () => {
  for (const [file, entry] of Object.entries(gold.documents)) {
    for (const source of entry.sources) {
      it(`${file} ${source.source}`, async () => {
        const candidates = await candidatesFor(file, source.source);
        const signatures = candidates.map((candidate) => candidate.signature);

        if (entry.negative) {
          expect(signatures, 'nothing worth charting').to.deep.equal([]);
          return;
        }
        for (const pattern of source.never ?? []) {
          const offered = signatures.filter((signature) => signatureMatches(signature, pattern));
          expect(offered, `never "${pattern}"`).to.deep.equal([]);
        }
        for (const options of [...(source.mustHave ?? []), ...(source.best ?? [])]) {
          expect(
            signatures.some((signature) =>
              options.some((pattern) => signatureMatches(signature, pattern)),
            ),
            `one of ${options.join(' | ')} among ${signatures.join(', ')}`,
          ).to.equal(true);
        }
        for (const label of source.forbiddenLabels ?? []) {
          for (const candidate of candidates.filter((c) => c.recipe.family !== 'scatter')) {
            expect(
              candidate.recipe.filter ?? '',
              `${candidate.signature} leaves out ${label}`,
            ).to.include(`!=${label}`);
          }
        }
        for (const candidate of candidates) {
          expect(candidate.score, candidate.signature).to.be.within(0, 100);
        }
      });
    }
  }
});
