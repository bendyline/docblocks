/**
 * Judge the wording of AI chart picks from earlier `eval:ai-charts` runs.
 *
 * The number check proves a caption's numbers are the chart's; it cannot
 * tell a takeaway from a label, or a sentence from a list. This asks a judge
 * model to score each picked chart's title and caption, beside the facts
 * DocBlocks computed for it (rebuilt here with the same code), on four
 * 1–5 axes:
 *
 * - faithful: every claim in the title and caption is supported by the facts;
 * - insight: the caption gives the point a reader of this section needs;
 * - clarity: one plain sentence with well-chosen numbers, not a list;
 * - title: a short takeaway, like a newspaper chart title, not a label.
 *
 *   npm run judge:ai-charts -- --endpoint http://127.0.0.1:18462/v1 --model qwen3.8-27b \
 *     --labels lfm3-1.7b-v4-s7,gemma4-e4b-v4-s7
 *
 * Writes reports/ai-charts/<label>/judged.json and prints each label's means.
 * A local judge is not docbench's pinned one: use it to compare runs, not to
 * publish a score.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AiResponseFormat } from '@bendyline/docblocks/host';
import { csvDataReader } from '@bendyline/squisq-formats/data';
import { extractJson } from '../packages/engine/src/ai/ai-json.js';
import { chatOnce } from '../packages/engine/src/ai/chat-once.js';
import {
  chartCandidates,
  chartMenu,
  describeRecipe,
} from '../packages/engine/src/ai/chart-plan.js';
import { findDataSources, type DataSource } from '../packages/engine/src/ai/chart-sources.js';
import { endpointChat, type RecordedCall } from '../packages/bench/src/endpoint.js';

const root = path.resolve(import.meta.dirname, '..');
const corpusDir = path.join(root, 'packages/bench/fixtures/ai-charts');

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const baseUrl = option('endpoint') ?? '';
const model = option('model') ?? 'judge';
const labels = (option('labels') ?? '').split(',').filter(Boolean);
if (!baseUrl || labels.length === 0) throw new Error('Pass --endpoint and --labels a,b,…');

const AXES = ['faithful', 'insight', 'clarity', 'title'] as const;
type Axis = (typeof AXES)[number];

const FORMAT: AiResponseFormat = {
  type: 'json_schema',
  name: 'chart_wording_review',
  schema: {
    type: 'object',
    properties: {
      reason: { type: 'string', maxLength: 300 },
      ...Object.fromEntries(
        AXES.map((axis) => [axis, { type: 'integer', minimum: 1, maximum: 5 }]),
      ),
    },
    required: ['reason', ...AXES],
    additionalProperties: false,
  },
};

interface StoredResult {
  readonly document: string;
  readonly source: string;
  readonly picks: readonly { signature: string; title: string; caption: string }[];
}

async function tableOf(source: DataSource): Promise<{ headers: string[]; rows: string[][] }> {
  if (source.kind === 'table') {
    return { headers: [...source.headers], rows: source.rows.map((row) => [...row]) };
  }
  const bytes = fs.readFileSync(path.join(corpusDir, source.path));
  const table = await csvDataReader.read(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { maxRows: 50_000 },
  );
  return { headers: table.headers, rows: table.rows };
}

const calls: RecordedCall[] = [];
const ai = endpointChat(
  {
    baseUrl,
    model,
    contextWindow: 8192,
    seed: 1,
    requestTimeoutMs: 300_000,
    fetch: globalThis.fetch.bind(globalThis),
    AbortController,
  },
  calls,
);

for (const label of labels) {
  const file = path.join(root, 'reports/ai-charts', label, 'results.json');
  const { results } = JSON.parse(fs.readFileSync(file, 'utf8')) as { results: StoredResult[] };
  const judged: {
    document: string;
    signature: string;
    scores: Record<Axis, number> | null;
    reason: string;
  }[] = [];
  for (const result of results) {
    if (result.picks.length === 0) continue;
    const markdown = fs.readFileSync(path.join(corpusDir, result.document), 'utf8');
    const title = /^#\s+(.+)$/mu.exec(markdown)?.[1]?.trim() ?? result.document;
    const source = findDataSources(markdown).find((entry) => entry.id === result.source);
    if (!source) continue;
    const table = await tableOf(source);
    const noun =
      source.kind === 'file'
        ? (source.path.split('/').pop() ?? 'rows').replace(/\.[^.]+$/u, '')
        : 'rows';
    const menu = chartMenu(chartCandidates(source, table), table, 50, noun);
    for (const pick of result.picks) {
      const item = menu.find((entry) => entry.candidate.signature === pick.signature);
      if (!item) continue;
      const outcome = await chatOnce(ai, {
        purpose: 'illustrate',
        temperature: 0,
        maxTokens: 300,
        searchKnowledge: false,
        responseFormat: FORMAT,
        messages: [
          {
            role: 'system',
            content:
              'You review the title and caption written for a chart in a document. You are given ' +
              "the document's section, what the chart draws, and the facts DocBlocks computed from " +
              'its data, which are correct. Score 1 to 5 on each axis. faithful: every claim in the ' +
              'title and caption is supported by the facts (5), or something is invented, wrong or ' +
              'overstated (1). insight: the caption gives the point a reader of this section needs ' +
              'from the chart (5), or only restates what is plotted (1). clarity: one plain, ' +
              'readable sentence with a few well-chosen numbers (5), or a list of figures or ' +
              'awkward phrasing (1). title: a short takeaway a reader gets at a glance, like a ' +
              'newspaper chart title (5), or a label such as "X by Y" (1). Give a one-sentence ' +
              'reason first. Return only the JSON object.',
          },
          {
            role: 'user',
            content: [
              `Document: ${title}`,
              `Section: ${source.heading}`,
              source.context ? `Section text: ${source.context}` : '',
              `Chart: ${describeRecipe(item.candidate.recipe, noun)}`,
              `Facts: ${item.facts.facts.join('; ')}`,
              `Title: ${pick.title}`,
              `Caption: ${pick.caption}`,
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
      });
      let scores: Record<Axis, number> | null = null;
      let reason = '';
      if (outcome.kind === 'ok') {
        const parsed = extractJson(outcome.text, 'object');
        if (parsed.ok) {
          const value = parsed.value as Record<string, unknown>;
          if (AXES.every((axis) => typeof value[axis] === 'number')) {
            scores = Object.fromEntries(
              AXES.map((axis) => [axis, value[axis] as number]),
            ) as Record<Axis, number>;
            reason = typeof value.reason === 'string' ? value.reason : '';
          }
        }
      }
      judged.push({ document: result.document, signature: pick.signature, scores, reason });
    }
  }
  fs.writeFileSync(path.join(path.dirname(file), 'judged.json'), JSON.stringify(judged, null, 2));
  const scored = judged.flatMap((entry) => (entry.scores ? [entry.scores] : []));
  const means = Object.fromEntries(
    AXES.map((axis) => [
      axis,
      Math.round(
        (scored.reduce((sum, entry) => sum + entry[axis], 0) / Math.max(1, scored.length)) * 100,
      ) / 100,
    ]),
  );
  process.stdout.write(
    `${label}: ${JSON.stringify(means)} over ${String(scored.length)} of ${String(judged.length)} picks\n`,
  );
}
