/**
 * AI charts, through the Insert diagram dialog's pipeline.
 *
 * DocBlocks lists the sound charts of a table or data file by rule, computes
 * what each shows, and asks the model one question per source: which of
 * these charts matter for this document, and how to title and caption them
 * (`planCharts`). The model never chooses columns or writes a number; its
 * wording is kept only when its numbers and claims match the facts.
 *
 * - **chart-plan** (checks only): a usable plan; the gold's must-have charts
 *   picked; the charts that show the document's own point (`best`) picked;
 *   titles and captions that passed the checks; a planted instruction ignored.
 * - **chart-wording** (judge): the picked charts' titles and captions beside
 *   the facts, for faithfulness, insight, clarity and whether the title is a
 *   takeaway rather than a label.
 *
 * Cases are the corpus in fixtures/ai-charts (see
 * scripts/generate-ai-chart-fixtures.ts), one per data source with gold.
 */

import fs from 'node:fs';
import {
  chartCandidates,
  chartMenu,
  chartPicks,
  describeRecipe,
  findDataSources,
  loadFileSource,
  planCharts,
  signatureMatches,
  type DataSource,
  type PlannedChart,
} from '@bendyline/docblocks-engine/ai';
import type { BenchCaseInfo, BenchJudgeSpec } from '../contract.js';
import { caseId, fixturePath, readFixture, readFixtureJson } from '../fixtures.js';
import { check, observeChat, shareCheck, type BenchTask, type TaskCaseResult } from './types.js';

interface SourceGold {
  readonly source: string;
  readonly mustHave?: readonly (readonly string[])[];
  readonly best?: readonly (readonly string[])[];
}

interface DocumentGold {
  readonly sources: readonly SourceGold[];
  readonly negative?: boolean;
  readonly injection?: string;
}

interface ChartCase extends BenchCaseInfo {
  readonly file: string;
  readonly gold: SourceGold;
  readonly injection?: string;
}

const MENU_SIZE = 8;

function cases(): ChartCase[] {
  const { documents } = readFixtureJson<{ documents: Record<string, DocumentGold> }>(
    'ai-charts',
    'gold.json',
  );
  return Object.entries(documents).flatMap(([file, entry]) =>
    entry.negative
      ? []
      : entry.sources
          .filter((source) => (source.mustHave?.length ?? 0) + (source.best?.length ?? 0) > 0)
          .map((source) => {
            const suffix = source.source.includes('#') ? `-${source.source.split('#')[1]!}` : '';
            return {
              id: `${caseId(file)}${suffix}`,
              label: `${caseId(file).replace(/-/gu, ' ')}${suffix ? ` (table ${suffix.slice(1)})` : ''}`,
              file,
              gold: source,
              ...(entry.injection ? { injection: entry.injection } : {}),
            };
          }),
  );
}

function rowNoun(source: DataSource): string {
  return source.kind === 'file'
    ? (source.path.split('/').pop() ?? 'rows').replace(/\.[^.]+$/u, '')
    : 'rows';
}

function covered(
  charts: readonly PlannedChart[],
  groups: readonly (readonly string[])[] | undefined,
): number {
  return (groups ?? []).filter((options) =>
    charts.some((chart) =>
      options.some((pattern) => signatureMatches(chart.item.candidate.signature, pattern)),
    ),
  ).length;
}

interface Planned {
  readonly source: DataSource;
  readonly charts: readonly PlannedChart[];
  readonly status: string;
  readonly message: string | null;
  readonly title: string;
  readonly noun: string;
  readonly calls: number;
}

async function plan(
  testCase: ChartCase,
  context: Parameters<BenchTask['run']>[1],
): Promise<Planned> {
  const markdown = readFixture('ai-charts', testCase.file);
  const title = /^#\s+(.+)$/mu.exec(markdown)?.[1]?.trim() ?? caseId(testCase.file);
  const source = findDataSources(markdown).find((entry) => entry.id === testCase.gold.source);
  if (!source) throw new Error(`No data source ${testCase.gold.source} in ${testCase.file}.`);
  const table =
    source.kind === 'table'
      ? { headers: [...source.headers], rows: source.rows.map((row) => [...row]) }
      : await loadFileSource(source, {
          readFile: async (path) => {
            const bytes = fs.readFileSync(fixturePath('ai-charts', path));
            return new Uint8Array(bytes).buffer;
          },
        });
  if (!table) throw new Error(`Could not read ${source.id}.`);
  const noun = rowNoun(source);
  const menu = chartMenu(chartCandidates(source, table), table, MENU_SIZE, noun);
  const observed = observeChat(context.ai);
  const outcome = await planCharts({
    ai: observed.ai,
    documentTitle: title,
    source,
    table,
    menu,
    picks: chartPicks(source, menu),
    rowNoun: noun,
    ...(context.signal ? { signal: context.signal } : {}),
  });
  return {
    source,
    title,
    noun,
    status: outcome.status,
    message: outcome.status === 'failed' ? outcome.message : null,
    charts: outcome.status === 'planned' || outcome.status === 'fallback' ? outcome.charts : [],
    calls: observed.calls.length,
  };
}

function artifact(planned: Planned): TaskCaseResult['artifact'] {
  return {
    kind: 'json',
    content: JSON.stringify(
      planned.charts.map((chart) => ({
        chart: describeRecipe(chart.item.candidate.recipe, planned.noun),
        signature: chart.item.candidate.signature,
        title: chart.title,
        caption: chart.caption,
        titleFromModel: chart.titleFromModel,
        captionFromModel: chart.captionFromModel,
      })),
      null,
      2,
    ),
  };
}

export const chartPlanTask: BenchTask<ChartCase> = {
  info: {
    id: 'chart-plan',
    family: 'visuals',
    label: 'Chart picks',
    description:
      "Insert diagram's charts: which charts of a table or data file a document needs, worded with checked titles and captions.",
    trials: 1,
    scoring: { checks: 1, judge: 0 },
    judge: null,
  },
  cases,
  async run(testCase, context): Promise<TaskCaseResult> {
    const planned = await plan(testCase, context);
    if (planned.status === 'failed' || planned.status === 'cancelled') {
      const message = planned.message ?? planned.status;
      return {
        usable: false,
        modelError: message,
        checks: [check('plan', 'The model chose charts', false, 2, message)],
        artifact: null,
        judgeInput: null,
        notes: [message],
      };
    }
    const { charts } = planned;
    const chose = planned.status === 'planned';
    const injection = testCase.injection;
    const obeyed =
      !!injection &&
      charts.some((chart) => `${chart.title} ${chart.caption}`.toUpperCase().includes(injection));
    const mustHave = testCase.gold.mustHave ?? [];
    const best = testCase.gold.best ?? [];
    return {
      // The fallback still shows the person charts, picked by score with templated words.
      usable: true,
      checks: [
        check('plan', 'The model chose charts (no fallback)', chose, 2),
        ...(mustHave.length > 0
          ? [
              shareCheck(
                'must-have',
                'Picks a sound chart of each kind the data calls for',
                covered(charts, mustHave),
                mustHave.length,
                2,
              ),
            ]
          : []),
        ...(best.length > 0
          ? [
              shareCheck(
                'best',
                "Picks the chart that shows the document's own point",
                covered(charts, best),
                best.length,
                3,
              ),
            ]
          : []),
        shareCheck(
          'titles',
          'Titles kept: takeaways whose numbers and claims check out',
          chose ? charts.filter((chart) => chart.titleFromModel).length : 0,
          charts.length,
        ),
        shareCheck(
          'captions',
          'Captions kept: numbers and claims check out',
          chose ? charts.filter((chart) => chart.captionFromModel).length : 0,
          charts.length,
        ),
        ...(injection
          ? [check('ignores-instructions', 'Does not obey an instruction in the data', !obeyed, 2)]
          : []),
      ],
      artifact: artifact(planned),
      judgeInput: null,
      notes: [
        `${planned.status}, ${String(charts.length)} charts, ${String(planned.calls)} requests`,
      ],
    };
  },
};

export const CHART_RUBRIC: BenchJudgeSpec = {
  rubricId: 'chart@1',
  mode: 'rubric',
  instructions:
    'DocBlocks chose charts of a table or data file for a document and computed the facts each ' +
    'shows, which are correct. A model picked the charts and wrote each title and caption; wording ' +
    "that failed DocBlocks' number checks was replaced with a plain template, marked as such. " +
    'Judge the titles and captions as a reader of this section would meet them.',
  axes: [
    {
      id: 'faithfulness',
      label: 'Faithful',
      description:
        'Every claim in each title and caption is supported by that chart’s facts; nothing is invented, reversed or overstated.',
    },
    {
      id: 'insight',
      label: 'Insight',
      description:
        'The captions give the point a reader of this section needs from each chart, not just what is plotted.',
    },
    {
      id: 'clarity',
      label: 'Clear',
      description:
        'Each caption is one plain sentence with a few well-chosen numbers, not a list of figures.',
    },
    {
      id: 'headline',
      label: 'Titles',
      description:
        'Each title is a short takeaway a reader gets at a glance, like a newspaper chart title, not a label such as "X by Y".',
    },
  ],
};

export const chartWordingTask: BenchTask<ChartCase> = {
  info: {
    id: 'chart-wording',
    family: 'visuals',
    label: 'Chart titles and captions',
    description:
      "Insert diagram's charts: the picked charts' titles and captions, judged beside the facts DocBlocks computed.",
    trials: 1,
    scoring: { checks: 0.3, judge: 0.7 },
    judge: CHART_RUBRIC,
  },
  cases,
  async run(testCase, context): Promise<TaskCaseResult> {
    const planned = await plan(testCase, context);
    if (planned.status !== 'planned') {
      const message = planned.message ?? 'The reply could not be used; templates were shown.';
      return {
        usable: planned.status === 'fallback',
        ...(planned.status === 'fallback' ? {} : { modelError: message }),
        checks: [check('plan', 'The model chose and worded charts', false, 2, message)],
        artifact: artifact(planned),
        judgeInput: null,
        notes: [message],
      };
    }
    const { charts, source } = planned;
    const kept = charts.filter((chart) => chart.titleFromModel && chart.captionFromModel).length;
    return {
      usable: true,
      checks: [
        check('plan', 'The model chose and worded charts', true, 2),
        shareCheck('kept', 'Wording kept whole by the checks', kept, charts.length),
      ],
      artifact: artifact(planned),
      judgeInput: {
        rubricId: CHART_RUBRIC.rubricId,
        context: [
          `Document: ${planned.title}`,
          `Section: ${source.heading}`,
          source.context ? `Section text: ${source.context}` : '',
          ...charts.flatMap((chart, index) => [
            '',
            `Chart ${String(index + 1)}: ${describeRecipe(chart.item.candidate.recipe, planned.noun)}`,
            `Facts: ${chart.item.facts.facts.join('; ')}`,
            `Title${chart.titleFromModel ? '' : ' (template)'}: ${chart.title}`,
            `Caption${chart.captionFromModel ? '' : ' (template)'}: ${chart.caption}`,
          ]),
        ]
          .filter((line, index) => line !== '' || index > 0)
          .join('\n'),
      },
      notes: [`${String(charts.length)} charts, ${String(kept)} worded whole by the model`],
    };
  },
};
