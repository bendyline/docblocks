/**
 * Analyze table: the rules that read one table, where a right-click lands
 * in the document, the checks on findings and requested charts, and the
 * dialog from opening to Insert.
 */

import { expect } from 'chai';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { EditorContextMenuContext } from '@bendyline/squisq-editor-react';
import type {
  AiChatCompletion,
  AiChatRequest,
  AiResult,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';

import { AiTableAnalysisDialog } from '../src/Ai/AiTableAnalysis.js';
import type { CompiledChart } from '@bendyline/docblocks-engine/ai/chart-compile';
import { enumerateCharts, seriesCandidate } from '@bendyline/docblocks-engine/ai/chart-candidates';
import { chartMenu, describeRecipe } from '@bendyline/docblocks-engine/ai/chart-plan';
import { headerUnit, profileTable } from '@bendyline/docblocks-engine/ai/chart-profile';
import {
  namedColumns,
  requestCharts,
  requestMenu,
} from '@bendyline/docblocks-engine/ai/chart-request';
import {
  findDataSources,
  locateTableAtOffset,
  locateTableByCells,
  type TableDataSource,
} from '@bendyline/docblocks-engine/ai/chart-sources';
import {
  checkFinding,
  columnSummaries,
  fallbackFindings,
  findingsMarkdown,
  parseFindings,
  withoutNames,
  tableNames,
} from '@bendyline/docblocks-engine/ai/table-findings';
import {
  contextMenuOnTable,
  locateContextMenuTable,
  renderedTableCells,
} from '../src/Ai/table-target.js';

// The root Mocha/tsx loader does not inherit the package's react-jsx setting.
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const SCORES = [
  '| Draft | Value |',
  '| --- | --: |',
  '| a | 1 |',
  '',
  '# Model results',
  '',
  'Bigger models scored higher this round.',
  '',
  '## Scores',
  '',
  'Each model ran every task three times.',
  '',
  '| Model | Docbench | Earlier round | Review | Writing | Diagrams |',
  '| --- | --: | --: | --: | --: | --: |',
  '| Alpha 5 | 88.0 | 87.1 | 85 | 90 | 90 |',
  '| Beta 2 Mini (26B-A3B) | 85.0 | 79.8 | 78 | 90 | 89 |',
  '| Gamma 3.8 27B | 82.0 | -- | 71 | 88 | 87 |',
  '| Delta 4B | 75.7 | 75.0 | 56 | 86 | 83 |',
  '| Echo X2 | 66.4 | 64.6 | 31 | 84 | 73 |',
  '',
  '## Notes',
  '',
  '| Term | Meaning |',
  '| --- | --- |',
  '| A | First |',
  '| B | Second |',
  '| C | Third |',
  '',
].join('\n');

function scoresSource(): TableDataSource {
  const source = findDataSources(SCORES).find((entry) => entry.id === 'table:scores');
  if (!source || source.kind !== 'table') throw new Error('The scores table is not a source.');
  return source;
}

function scoresTable() {
  const source = scoresSource();
  return { headers: [...source.headers], rows: source.rows.map((row) => [...row]) };
}

describe('Analyze table › reading the table', () => {
  it('does not take a note about the values for a unit', () => {
    expect(headerUnit('Docbench (95% range)')).to.deep.equal({
      name: 'Docbench (95% range)',
      unit: '',
    });
    expect(headerUnit('Revenue ($K)').unit).to.equal('$K');
    expect(headerUnit('Wait (min)').unit).to.equal('min');
  });

  it('reads placeholders as gaps and never sums a panel of scores', () => {
    const { headers, rows } = scoresTable();
    const profile = profileTable(headers, rows);
    const earlier = profile.columns.find((column) => column.header === 'Earlier round')!;
    expect(earlier.role).to.equal('measure');
    expect(earlier.numbers[2]).to.equal(null);
    expect(earlier.filled).to.equal(4);
    for (const header of ['Docbench', 'Review', 'Writing', 'Diagrams']) {
      expect(profile.columns.find((column) => column.header === header)?.additive, header).to.equal(
        false,
      );
    }
    // No chart of the panel offers one model's "share of the total".
    const facts = chartMenu(enumerateCharts(profile, { thorough: true }), { headers, rows }, 30)
      .flatMap((item) => item.facts.facts)
      .join('\n');
    expect(facts).not.to.contain('of the total');
  });

  it('offers a bar chart of values that differ a little only when the person asked', () => {
    const { headers, rows } = scoresTable();
    const profile = profileTable(headers, rows);
    const writing = (list: ReturnType<typeof enumerateCharts>) =>
      list.some(
        (candidate) =>
          candidate.recipe.family === 'category' && candidate.recipe.values[0] === 'Writing',
      );
    expect(writing(enumerateCharts(profile))).to.equal(false);
    expect(writing(enumerateCharts(profile, { thorough: true }))).to.equal(true);
  });

  it('caps the scatter plots on a menu', () => {
    const { headers, rows } = scoresTable();
    const candidates = enumerateCharts(profileTable(headers, rows), { thorough: true });
    expect(candidates.filter((c) => c.recipe.family === 'scatter').length).to.be.above(2);
    const menu = chartMenu(candidates, { headers, rows }, 10, undefined, { maxScatter: 2 });
    expect(menu.filter((item) => item.candidate.recipe.family === 'scatter')).to.have.length(2);
    expect(menu.filter((item) => item.candidate.recipe.family === 'category').length).to.be.above(
      2,
    );
  });

  it('builds a side-by-side chart of named measures that share a scale', () => {
    const { headers, rows } = scoresTable();
    const profile = profileTable(headers, rows);
    const series = seriesCandidate(profile, ['Review', 'Writing']);
    expect(series?.recipe.template).to.equal('columnChart');
    expect(series?.recipe.values).to.deep.equal(['Review', 'Writing']);
    expect(seriesCandidate(profile, ['Review'])).to.equal(null);
  });
});

describe('Analyze table › finding the table that was clicked', () => {
  it('matches rendered cells to the written table, and explains the ones it cannot chart', () => {
    const { headers, rows } = scoresTable();
    const found = locateTableByCells(SCORES, { headers, rows }, 1);
    expect(found.status).to.equal('found');
    expect(found.status === 'found' && found.source.id).to.equal('table:scores');

    const before = locateTableByCells(SCORES, { headers: ['Draft', 'Value'], rows: [['a', '1']] });
    expect(before).to.deep.equal({ status: 'unavailable', reason: 'no-heading' });

    const notes = locateTableByCells(SCORES, {
      headers: ['Term', 'Meaning'],
      rows: [
        ['A', 'First'],
        ['B', 'Second'],
        ['C', 'Third'],
      ],
    });
    expect(notes).to.deep.equal({ status: 'unavailable', reason: 'not-chartable' });
  });

  it('reads past rendering differences: footnote marks, emphasis, spacing', () => {
    const { headers, rows } = scoresTable();
    const shown = {
      headers,
      rows: rows.map((row, index) =>
        index === 0 ? [`${row[0]!} 2`, ...row.slice(1)] : row.map((cell) => ` ${cell} `),
      ),
    };
    const found = locateTableByCells(SCORES, shown);
    expect(found.status === 'found' && found.source.id).to.equal('table:scores');
  });

  it('finds the table holding the Source view caret', () => {
    const offset = SCORES.indexOf('| Delta 4B');
    const found = locateTableAtOffset(SCORES, offset);
    expect(found.status === 'found' && found.source.id).to.equal('table:scores');
    expect(locateTableAtOffset(SCORES, SCORES.indexOf('Each model'))).to.deep.equal({
      status: 'unavailable',
      reason: 'not-found',
    });
  });

  it('reads a right-clicked table in Write view, and only there', () => {
    const surface = document.createElement('div');
    surface.className = 'squisq-editor-content';
    surface.innerHTML = [
      '<table><tbody><tr><th>Draft</th><th>Value</th></tr><tr><td>a</td><td>1</td></tr></tbody></table>',
      '<table><tbody>',
      `<tr>${scoresTable()
        .headers.map((header) => `<th><p>${header}</p></th>`)
        .join('')}</tr>`,
      ...scoresTable().rows.map(
        (row) => `<tr>${row.map((cell) => `<td><p>${cell}</p></td>`).join('')}</tr>`,
      ),
      '</tbody></table>',
    ].join('');
    document.body.append(surface);
    const cell = surface.querySelectorAll('table')[1]!.querySelector('td')!;
    const context = {
      view: 'wysiwyg',
      selectedText: '',
      hasSelection: false,
      editable: true,
      clientX: 0,
      clientY: 0,
      target: cell,
    } as EditorContextMenuContext;
    expect(renderedTableCells(surface.querySelectorAll('table')[1]!)?.rows).to.have.length(5);
    expect(contextMenuOnTable(context, null)).to.equal(true);
    const located = locateContextMenuTable(context, SCORES, null);
    expect(located.status === 'found' && located.source.id).to.equal('table:scores');
    expect(contextMenuOnTable({ ...context, view: 'preview' }, null)).to.equal(false);
    expect(contextMenuOnTable({ ...context, target: surface }, null)).to.equal(false);
    surface.remove();
  });

  it('reads the Source view caret line', () => {
    const lines = SCORES.split('\n');
    const lineNumber = lines.findIndex((line) => line.startsWith('| Delta 4B')) + 1;
    const editor = {
      getPosition: () => ({ lineNumber, column: 3 }),
      getModel: () => ({
        getLineContent: (line: number) => lines[line - 1] ?? '',
        getOffsetAt: (position: { lineNumber: number; column: number }) =>
          lines.slice(0, position.lineNumber - 1).join('\n').length + position.column,
      }),
    };
    const context = {
      view: 'raw',
      selectedText: '',
      hasSelection: false,
      editable: true,
      clientX: 0,
      clientY: 0,
      target: document.body,
    } as EditorContextMenuContext;
    expect(contextMenuOnTable(context, editor)).to.equal(true);
    const located = locateContextMenuTable(context, SCORES, editor);
    expect(located.status === 'found' && located.source.id).to.equal('table:scores');
  });
});

describe('Analyze table › findings', () => {
  function basis() {
    const { headers, rows } = scoresTable();
    const profile = profileTable(headers, rows);
    const menu = chartMenu(enumerateCharts(profile, { thorough: true }), { headers, rows }, 10);
    return { profile, summaries: columnSummaries(profile), menu };
  }

  it('summarizes each measure by its highest, lowest and spread', () => {
    const { summaries } = basis();
    const review = summaries.find((summary) => summary.column === 'Review')!;
    expect(review.facts).to.include('highest Alpha 5 85');
    expect(review.facts).to.include('lowest Echo X2 31');
    expect(review.facts).to.include('spread 54');
    const earlier = summaries.find((summary) => summary.column === 'Earlier round')!;
    expect(earlier.facts).to.include('no value in 1 of 5 rows');
  });

  it('reads past the digits in names, and keeps every other number to the table and its facts', () => {
    const facts = basis();
    const names = tableNames(facts.profile);
    expect(withoutNames('Gamma 3.8 27B trails Beta 2 Mini on review.', names)).not.to.match(/\d/u);
    const review = facts.summaries.find((summary) => summary.column === 'Review')!.id;
    expect(
      checkFinding(
        'Review spreads 54 points, from 31 for Echo X2 to 85 for Alpha 5.',
        [review],
        facts,
      ),
    ).to.equal(true);
    expect(checkFinding('Gamma 3.8 27B scores 71 on review.', [review], facts)).to.equal(true);
    // 60 is in no cell and no fact.
    expect(checkFinding('Review spreads 60 points.', [review], facts)).to.equal(false);
    // A multiple the cited facts do not give.
    const writing = facts.summaries.find((summary) => summary.column === 'Writing')!.id;
    expect(checkFinding('Alpha 5 doubled Echo X2 on writing.', [writing], facts)).to.equal(false);
  });

  it('reads findings from a reply, and falls back to DocBlocks’ captions', () => {
    const facts = basis();
    const ids = [...facts.summaries, ...facts.menu].map((item) => item.id);
    const parsed = parseFindings(
      JSON.stringify({
        findings: [
          { basis: ['k3', 'nope'], text: 'Review separates the models far more than writing.' },
          { basis: ['K1'], text: 'short' },
        ],
      }),
      ids,
    );
    expect(parsed).to.deep.equal([
      { basis: ['K3'], text: 'Review separates the models far more than writing.' },
    ]);
    expect(parseFindings('no json here', ids)).to.equal(null);
    const fallback = fallbackFindings(facts);
    expect(fallback.length).to.be.within(1, 3);
    expect(fallback.every((finding) => !finding.fromModel)).to.equal(true);
    expect(findingsMarkdown(fallback)).to.match(/^- /u);
  });
});

describe('Analyze table › charts asked for in words', () => {
  it('ranks the charts that use the columns a request names', () => {
    const source = scoresSource();
    const table = scoresTable();
    const profile = profileTable(table.headers, table.rows);
    expect(namedColumns(profile, 'docbench against the earlier round')).to.deep.equal([
      'Docbench',
      'Earlier round',
    ]);
    const scatter = requestMenu(source, table, 'Docbench against the earlier round');
    expect(scatter.menu[0]?.candidate.recipe.family).to.equal('scatter');
    expect(
      scatter.menu[0]?.candidate.recipe.values.concat(scatter.menu[0].candidate.recipe.label),
    ).to.have.members(['Docbench', 'Earlier round']);
    const compare = requestMenu(source, table, 'compare review and writing side by side');
    expect(describeRecipe(compare.menu[0]!.candidate.recipe)).to.equal(
      'Column chart of Review and Writing by Model',
    );
  });

  it('accepts no chart as an answer, and falls back only when the request named columns', async () => {
    const source = scoresSource();
    const table = scoresTable();
    const reply = (text: string): Pick<DocBlocksHostAiAPI, 'chat'> => ({
      chat: () => ({
        done: Promise.resolve<AiResult<AiChatCompletion>>({
          ok: true,
          value: { text, finishReason: 'stop', model: 'm', usage: null },
        }),
        cancel: () => undefined,
      }),
    });
    const ask = async (words: string, text: string) => {
      const { menu, fits } = requestMenu(source, table, words);
      return requestCharts({
        ai: reply(text),
        documentTitle: 'Model results',
        source,
        request: words,
        menu,
        fits,
      });
    };
    const none = await ask('a map of the world', '{"charts":[]}');
    expect(none).to.deep.equal({ status: 'chosen', charts: [] });
    const named = await ask('docbench against the earlier round', 'not json');
    expect(named.status).to.equal('fallback');
    expect(named.status === 'fallback' && named.charts).to.have.length(1);
    const vague = await ask('something nice', 'not json');
    expect(vague.status === 'fallback' && vague.charts).to.have.length(0);
  });
});

describe('AiTableAnalysisDialog', () => {
  async function waitFor(check: () => boolean, label: string) {
    for (let i = 0; i < 300; i++) {
      if (check()) return;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    throw new Error(`Timed out waiting for ${label}: ${document.body.textContent ?? ''}`);
  }

  function scriptedAi() {
    const requests: AiChatRequest[] = [];
    const answer = (request: AiChatRequest): string => {
      const menu = request.messages[1]?.content ?? '';
      const id = (pattern: RegExp) => pattern.exec(menu)?.[1] ?? 'C1';
      switch (request.responseFormat?.name) {
        case 'chart_plan':
          return JSON.stringify({
            charts: [
              {
                id: id(/(C\d+): \w+ chart of Docbench by Model/u),
                title: 'Alpha 5 leads on docbench',
                caption: 'Alpha 5 scored 88, ahead of Beta 2 Mini at 85.',
              },
            ],
          });
        case 'table_findings': {
          const review = /(K\d+): Review:/u.exec(menu)?.[1] ?? 'K1';
          return JSON.stringify({
            findings: [
              {
                basis: [review],
                text: 'Review spreads 54 points, from 31 for Echo X2 to 85 for Alpha 5.',
              },
              // Invented: 60 is in no cell and no fact, so it is dropped.
              { basis: [review], text: 'Review averages 60 across the models.' },
            ],
          });
        }
        case 'chart_request':
          return JSON.stringify({
            charts: [
              {
                id: id(/(C\d+): Column chart of Review and Writing by Model/u),
                title: 'Writing barely separates the models',
                caption: 'Writing stays between 84 and 90 while review ranges widely.',
              },
            ],
          });
        default:
          return '{}';
      }
    };
    const api: Pick<DocBlocksHostAiAPI, 'chat'> = {
      chat(request) {
        requests.push(request);
        return {
          done: Promise.resolve<AiResult<AiChatCompletion>>({
            ok: true,
            value: { text: answer(request), finishReason: 'stop', model: 'm', usage: null },
          }),
          cancel: () => undefined,
        };
      },
    };
    return { api, requests };
  }

  function Preview({ compiled }: { compiled: CompiledChart }) {
    return createElement('div', { className: 'test-preview' }, compiled.title);
  }

  it('suggests charts and findings for one table, takes a request, and inserts as one edit set', async () => {
    const { api, requests } = scriptedAi();
    const applied: { text: string; start: number }[][] = [];
    let closed = false;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(AiTableAnalysisDialog, {
          ai: api,
          target: { status: 'found', source: scoresSource() },
          documentSource: SCORES,
          getDocumentSource: () => SCORES,
          applySourceEdits: (edits) => {
            applied.push(edits.map((edit) => ({ text: edit.text, start: edit.start })));
            return true;
          },
          Preview,
          onClose: () => {
            closed = true;
          },
        }),
      );
    });
    const button = (label: string) =>
      Array.from(document.body.querySelectorAll('button')).find(
        (candidate) => candidate.textContent === label,
      );
    const text = () => document.body.textContent ?? '';
    await waitFor(() => text().includes('Review spreads 54 points'), 'the findings');
    expect(requests.map((request) => request.responseFormat?.name)).to.deep.equal([
      'chart_plan',
      'table_findings',
    ]);
    expect(text()).to.contain('Alpha 5 leads on docbench');
    expect(text()).not.to.contain('Review averages 60');
    // The picked chart is ticked and previewed; findings wait to be ticked.
    expect(document.body.querySelector('.test-preview')?.textContent).to.equal(
      'Alpha 5 leads on docbench',
    );
    expect(button('Insert 1 chart')).to.not.equal(undefined);
    const finding = Array.from(document.body.querySelectorAll('.db-ai-finding input'))[0] as
      | HTMLInputElement
      | undefined;
    expect(finding?.checked).to.equal(false);
    await act(async () => finding?.click());
    expect(button('Insert 1 chart and 1 finding')).to.not.equal(undefined);

    // Ask for another chart in words.
    const textarea = document.body.querySelector<HTMLTextAreaElement>(
      '.db-ai-analysis-ask textarea',
    )!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setValue?.call(textarea, 'Compare review and writing');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Ask')?.click());
    await waitFor(() => text().includes('Writing barely separates the models'), 'the asked chart');
    expect(requests.at(-1)?.responseFormat?.name).to.equal('chart_request');
    expect(requests.at(-1)?.messages[1]?.content).to.contain('Compare review and writing');
    expect(text()).to.contain('Here is a chart for that.');
    expect(button('Insert 2 charts and 1 finding')).to.not.equal(undefined);

    await act(async () => button('Insert 2 charts and 1 finding')?.click());
    expect(applied).to.have.length(1);
    const inserted = applied[0]!.map((edit) => edit.text).join('\n');
    expect(inserted).to.contain('{#scores}');
    expect(inserted).to.contain('data=#scores');
    expect(inserted).to.contain('valueColumns=Review,Writing');
    expect(inserted).to.contain(
      '- Review spreads 54 points, from 31 for Echo X2 to 85 for Alpha 5.',
    );
    // Findings go right after the table, before the section's end.
    const findingsEdit = applied[0]!.find((edit) => edit.text.includes('Review spreads'))!;
    expect(findingsEdit.start).to.be.at.most(SCORES.indexOf('## Notes'));
    expect(closed).to.equal(true);
    await act(async () => root.unmount());
    container.remove();
  });

  it('explains a table it cannot analyze', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(AiTableAnalysisDialog, {
          ai: scriptedAi().api,
          target: { status: 'unavailable', reason: 'no-heading' },
          documentSource: SCORES,
          getDocumentSource: () => SCORES,
          applySourceEdits: () => true,
          Preview,
          onClose: () => undefined,
        }),
      );
    });
    expect(document.body.textContent).to.contain('Add a heading above this table');
    await act(async () => root.unmount());
    container.remove();
  });
});
