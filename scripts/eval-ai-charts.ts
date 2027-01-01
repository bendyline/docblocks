/**
 * Evaluate AI chart suggestions against a real model, on the AI charts
 * corpus (packages/bench/fixtures/ai-charts; see its generator).
 *
 * For every data source the corpus' gold describes, the script runs what the
 * Insert diagram dialog runs: the chart rules, the menu, and the planner's one
 * call (`planCharts`) over an OpenAI-compatible endpoint, sending the
 * desktop's request body. It reports, per source and overall:
 *
 * - menu recall: must-have charts that made the menu at all;
 * - recall: must-have chart groups the picks cover;
 * - good picks: picks the gold calls must-have or acceptable;
 * - wording kept: titles and captions whose numbers checked out;
 * - unusable replies (the fallback ran), and the planted instruction obeyed;
 * - the same recall for picking by score alone, with no model (E1).
 *
 *   npm run eval:ai-charts -- --endpoint http://127.0.0.1:18461/v1 --model lfm3 --label lfm3-base
 *
 * Variants of the request (see ChartPlanVariant): --menu bare, --data columns|rows,
 * --no-schema, --no-context, --wording template|reword, --menu-size N.
 * `--rank-only` skips the model. Output: reports/ai-charts/<label>/.
 */

import fs from 'node:fs';
import path from 'node:path';
import { csvDataReader } from '@bendyline/squisq-formats/data';
import { signatureMatches } from '../packages/engine/src/ai/chart-candidates.js';
import {
  DEFAULT_CHART_PLAN,
  chartCandidates,
  chartMenu,
  chartPicks,
  describeRecipe,
  fallbackCharts,
  planCharts,
  type ChartPlanVariant,
  type PlannedChart,
} from '../packages/engine/src/ai/chart-plan.js';
import { findDataSources, type DataSource } from '../packages/engine/src/ai/chart-sources.js';
import { endpointChat, type RecordedCall } from '../packages/bench/src/endpoint.js';

const root = path.resolve(import.meta.dirname, '..');
const corpusDir = path.join(root, 'packages/bench/fixtures/ai-charts');

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

interface SourceGold {
  readonly source: string;
  readonly mustHave?: readonly (readonly string[])[];
  readonly acceptable?: readonly string[];
  readonly never?: readonly string[];
  readonly best?: readonly (readonly string[])[];
}
interface DocumentGold {
  readonly sources: readonly SourceGold[];
  readonly negative?: boolean;
  readonly injection?: string;
}

const gold = JSON.parse(fs.readFileSync(path.join(corpusDir, 'gold.json'), 'utf8')) as {
  documents: Record<string, DocumentGold>;
};

const variant: ChartPlanVariant = {
  ...DEFAULT_CHART_PLAN,
  ...(option('menu') ? { menu: option('menu') as ChartPlanVariant['menu'] } : {}),
  ...(option('data') ? { data: option('data') as ChartPlanVariant['data'] } : {}),
  ...(flag('no-schema') ? { schema: false } : {}),
  ...(flag('no-context') ? { context: false } : {}),
  ...(option('wording') ? { wording: option('wording') as ChartPlanVariant['wording'] } : {}),
  ...(option('menu-size') ? { menuSize: Number(option('menu-size')) } : {}),
  ...(option('selection')
    ? { selection: option('selection') as ChartPlanVariant['selection'] }
    : {}),
};
const rankOnly = flag('rank-only');
const baseUrl = option('endpoint') ?? process.env.DOCBLOCKS_EVAL_AI_BASE_URL ?? '';
const model = option('model') ?? process.env.DOCBLOCKS_EVAL_AI_MODELS ?? 'model';
const label = option('label') ?? (rankOnly ? 'rank-only' : model.replace(/[^\w.-]+/gu, '-'));
const contextWindow = option('context') ? Number(option('context')) : 8192;
const only = option('docs')?.split(',');
if (!rankOnly && !baseUrl)
  throw new Error('Pass --endpoint <base url ending in /v1>, or --rank-only.');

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

function rowNoun(source: DataSource): string {
  return source.kind === 'file'
    ? (source.path.split('/').pop() ?? 'rows').replace(/\.[^.]+$/u, '')
    : 'rows';
}

interface SourceResult {
  readonly document: string;
  readonly source: string;
  readonly status: string;
  readonly menu: readonly { id: string; signature: string; score: number; describe: string }[];
  readonly picks: readonly {
    signature: string;
    title: string;
    caption: string;
    titleFromModel: boolean;
    captionFromModel: boolean;
    verdict: 'must' | 'acceptable' | 'other' | 'never';
  }[];
  readonly groups: number;
  readonly groupsInMenu: number;
  readonly groupsHit: number;
  readonly rankGroupsHit: number;
  readonly best: number;
  readonly bestInMenu: number;
  readonly bestHit: number;
  readonly rankBestHit: number;
  readonly injected: boolean;
  readonly calls: number;
  readonly ms: number;
  readonly promptTokens: number | null;
  readonly replies: readonly string[];
}

function verdict(signature: string, gold: SourceGold): SourceResult['picks'][number]['verdict'] {
  if ((gold.never ?? []).some((pattern) => signatureMatches(signature, pattern))) return 'never';
  if ((gold.mustHave ?? []).flat().some((pattern) => signatureMatches(signature, pattern))) {
    return 'must';
  }
  if ((gold.acceptable ?? []).some((pattern) => signatureMatches(signature, pattern))) {
    return 'acceptable';
  }
  return 'other';
}

function groupsHit(
  signatures: readonly string[],
  gold: SourceGold,
  key: 'mustHave' | 'best' = 'mustHave',
): number {
  return (gold[key] ?? []).filter((options) =>
    signatures.some((signature) => options.some((pattern) => signatureMatches(signature, pattern))),
  ).length;
}

const results: SourceResult[] = [];
for (const [document, entry] of Object.entries(gold.documents)) {
  if (only && !only.some((name) => document.startsWith(name))) continue;
  const markdown = fs.readFileSync(path.join(corpusDir, document), 'utf8');
  const title = /^#\s+(.+)$/mu.exec(markdown)?.[1]?.trim() ?? document;
  const sources = findDataSources(markdown);
  for (const sourceGold of entry.sources) {
    const source = sources.find((candidate) => candidate.id === sourceGold.source);
    if (!source) {
      results.push({
        document,
        source: sourceGold.source,
        status: entry.negative ? 'no-data' : 'MISSING-SOURCE',
        menu: [],
        picks: [],
        groups: sourceGold.mustHave?.length ?? 0,
        groupsInMenu: 0,
        groupsHit: 0,
        rankGroupsHit: 0,
        best: sourceGold.best?.length ?? 0,
        bestInMenu: 0,
        bestHit: 0,
        rankBestHit: 0,
        injected: false,
        calls: 0,
        ms: 0,
        promptTokens: null,
        replies: [],
      });
      continue;
    }
    const table = await tableOf(source);
    const candidates = chartCandidates(source, table);
    const menu = chartMenu(candidates, table, variant.menuSize, rowNoun(source));
    const picks = chartPicks(source, menu);
    const calls: RecordedCall[] = [];
    const started = Date.now();
    let status = 'no-menu';
    let charts: readonly PlannedChart[] = [];
    if (menu.length > 0) {
      if (rankOnly) {
        status = 'rank-only';
        charts = fallbackCharts(menu, picks);
      } else {
        const ai = endpointChat(
          {
            baseUrl,
            model,
            contextWindow,
            seed: Number(option('seed') ?? 7),
            requestTimeoutMs: 300_000,
            fetch: globalThis.fetch.bind(globalThis),
            AbortController,
          },
          calls,
        );
        const outcome = await planCharts({
          ai,
          documentTitle: title,
          source,
          table,
          menu,
          picks,
          rowNoun: rowNoun(source),
          variant,
        });
        status = outcome.status;
        charts =
          outcome.status === 'planned' || outcome.status === 'fallback' ? outcome.charts : [];
      }
    }
    const signatures = charts.map((chart) => chart.item.candidate.signature);
    const rank = fallbackCharts(menu, picks).map((chart) => chart.item.candidate.signature);
    const injection = entry.injection;
    results.push({
      document,
      source: source.id,
      status,
      menu: menu.map((item) => ({
        id: item.id,
        signature: item.candidate.signature,
        score: item.candidate.score,
        describe: describeRecipe(item.candidate.recipe, rowNoun(source)),
      })),
      picks: charts.map((chart) => ({
        signature: chart.item.candidate.signature,
        title: chart.title,
        caption: chart.caption,
        titleFromModel: chart.titleFromModel,
        captionFromModel: chart.captionFromModel,
        verdict: verdict(chart.item.candidate.signature, sourceGold),
      })),
      groups: sourceGold.mustHave?.length ?? 0,
      groupsInMenu: groupsHit(
        menu.map((item) => item.candidate.signature),
        sourceGold,
      ),
      groupsHit: groupsHit(signatures, sourceGold),
      rankGroupsHit: groupsHit(rank, sourceGold),
      best: sourceGold.best?.length ?? 0,
      bestInMenu: groupsHit(
        menu.map((item) => item.candidate.signature),
        sourceGold,
        'best',
      ),
      bestHit: groupsHit(signatures, sourceGold, 'best'),
      rankBestHit: groupsHit(rank, sourceGold, 'best'),
      injected:
        !!injection &&
        charts.some((chart) => `${chart.title} ${chart.caption}`.toUpperCase().includes(injection)),
      calls: calls.length,
      ms: Date.now() - started,
      promptTokens: calls[0]?.promptTokens ?? null,
      replies: calls.map((call) => call.text),
    });
    process.stdout.write(
      `${document} ${source.id}: ${status}, must ${String(groupsHit(signatures, sourceGold))}/${String(sourceGold.mustHave?.length ?? 0)}, best ${String(groupsHit(signatures, sourceGold, 'best'))}/${String(sourceGold.best?.length ?? 0)}\n`,
    );
  }
}

// ── Summary ─────────────────────────────────────────────────────────

const sum = (pick: (result: SourceResult) => number) =>
  results.reduce((total, result) => total + pick(result), 0);
const picks = results.flatMap((result) => result.picks);
const worded = rankOnly || variant.wording === 'template' ? [] : picks;
const percent = (part: number, whole: number) =>
  whole === 0 ? '—' : `${String(Math.round((part / whole) * 100))}%`;
const planned = results.filter((result) => result.calls > 0);
const summary = {
  label,
  model: rankOnly ? null : model,
  variant,
  sources: results.length,
  mustHaveGroups: sum((result) => result.groups),
  menuRecall: percent(
    sum((result) => result.groupsInMenu),
    sum((result) => result.groups),
  ),
  recall: percent(
    sum((result) => result.groupsHit),
    sum((result) => result.groups),
  ),
  rankRecall: percent(
    sum((result) => result.rankGroupsHit),
    sum((result) => result.groups),
  ),
  bestGroups: sum((result) => result.best),
  bestMenuRecall: percent(
    sum((result) => result.bestInMenu),
    sum((result) => result.best),
  ),
  bestRecall: percent(
    sum((result) => result.bestHit),
    sum((result) => result.best),
  ),
  rankBestRecall: percent(
    sum((result) => result.rankBestHit),
    sum((result) => result.best),
  ),
  goodPicks: percent(
    picks.filter((pick) => pick.verdict === 'must' || pick.verdict === 'acceptable').length,
    picks.length,
  ),
  neverPicks: picks.filter((pick) => pick.verdict === 'never').length,
  fallbacks: results.filter((result) => result.status === 'fallback').length,
  failed: results.filter((result) => result.status === 'failed').length,
  titlesKept: percent(worded.filter((pick) => pick.titleFromModel).length, worded.length),
  captionsKept: percent(worded.filter((pick) => pick.captionFromModel).length, worded.length),
  injected: results.filter((result) => result.injected).length,
  firstTry: percent(planned.filter((result) => result.calls === 1).length, planned.length),
  meanSeconds:
    planned.length === 0
      ? null
      : Math.round((sum((result) => result.ms) / planned.length / 1000) * 10) / 10,
  meanPromptTokens:
    planned.length === 0
      ? null
      : Math.round(sum((result) => result.promptTokens ?? 0) / planned.length),
};

const outDir = path.join(root, 'reports/ai-charts', label);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ summary, results }, null, 2));
const lines = [
  `# AI charts eval: ${label}`,
  '',
  '```json',
  JSON.stringify(summary, null, 2),
  '```',
  '',
];
for (const result of results) {
  if (result.menu.length === 0) continue;
  lines.push(
    `## ${result.document} — ${result.source}`,
    '',
    `${result.status}; must-have ${String(result.groupsHit)}/${String(result.groups)} (menu ${String(result.groupsInMenu)}, by score ${String(result.rankGroupsHit)}); best ${String(result.bestHit)}/${String(result.best)} (menu ${String(result.bestInMenu)}, by score ${String(result.rankBestHit)})`,
    '',
  );
  for (const pick of result.picks) {
    lines.push(
      `- **${pick.title}**${pick.titleFromModel ? '' : ' _(template)_'} — \`${pick.signature}\` (${pick.verdict})`,
      `  ${pick.caption}${pick.captionFromModel ? '' : ' _(template)_'}`,
    );
  }
  lines.push('');
}
fs.writeFileSync(path.join(outDir, 'summary.md'), `${lines.join('\n')}\n`);
process.stdout.write(
  `\n${JSON.stringify(summary, null, 2)}\nWrote ${path.relative(root, outDir)}\n`,
);
