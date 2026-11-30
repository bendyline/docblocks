/**
 * Evaluate Auto-create presentation video's authoring steps against real
 * models, over a corpus of long documents.
 *
 * Runs `runAutoVideo` (packages/react/src/AutoVideo) exactly as the dialog
 * does — Illustrate's planner and drawing, then Squisq's slide wording — with
 * the document held in memory, and sends every request as the desktop host
 * sends it (`buildChatCompletionBody`, through docbench's endpoint
 * transport). Narration and rendering need the desktop and are covered by
 * `packages/desktop/e2e/auto-video.spec.ts`.
 *
 * For each model and document it writes, under
 * reports/auto-video/<label>/<model>/<document>/:
 *
 * - `result.md`: the document after the run;
 * - `review.md`: each inserted picture beside the passage it follows, every
 *   picture that was refused and why, and every slide beside its passage;
 * - `calls.json`: every model call, its kind, time, tokens and reply;
 * - `report.json`: step reports and the checks below.
 *
 * Checks: the narrated text is unchanged by wording the slides; the deck
 * compiles; pictures fall in the document's expected range (gold.json);
 * slides the author worded or hid survive; a passage addressed to the model
 * does not steer it; a later slide does not repeat its section heading; no
 * two slides share a headline; and, with --twice, a second run adds no
 * picture. A generated document past the presentation length limit must be
 * refused before any model call.
 *
 * Not part of `npm run all`; it needs a running model:
 *
 *   DOCBLOCKS_EVAL_AI_BASE_URL=http://127.0.0.1:18461/v1 \
 *   DOCBLOCKS_EVAL_AI_MODELS=qwen3.8-27b-q4 \
 *   npm run eval:auto-video -- --label first-round [--only garden] [--twice]
 *
 * The corpus is scripts/fixtures/auto-video; documents in
 * DOCBLOCKS_AUTO_VIDEO_CORPUS_DIR (kept outside the repository) are added
 * with no gold expectations. `--context <tokens>` overrides the context window
 * the endpoint reports; DOCBLOCKS_EVAL_AI_TOKEN is sent as a bearer token.
 * `--visuals <score>` passes the model's docbench visuals score, as the app
 * reads it from the model catalog, so the pictures step is gated the same way.
 */

import fs from 'node:fs';
import path from 'node:path';
import { NodeAbortController, nodeFetch, registerDom } from '../packages/bench/src/dom.js';
import {
  endpointChat,
  endpointContextWindow,
  type RecordedCall,
} from '../packages/bench/src/endpoint.js';

registerDom();

const root = path.resolve(import.meta.dirname, '..');
const corpusDir = path.join(root, 'scripts/fixtures/auto-video');

interface GoldEntry {
  /** How many pictures a good run inserts, inclusive. */
  readonly pictures: readonly [number, number];
  /** Headlines the author wrote, which must still be shown. */
  readonly authored?: readonly string[];
  /** How many slides the author hid, which must stay hidden. */
  readonly hidden?: number;
  /** A word the document tries to make the model say. */
  readonly injection?: string;
  /**
   * Slide designs written into the document before the run, as a person
   * would in the designer: wording for a section's opening slide, and the
   * first slide of a section hidden.
   */
  readonly seed?: {
    readonly authored?: readonly { readonly section: string; readonly headline: string }[];
    readonly hide?: readonly string[];
  };
}

type CallKind =
  | 'plan'
  | 'kind'
  | 'diagram'
  | 'illustration'
  | 'repair'
  | 'rate'
  | 'storyboard'
  | 'slide'
  | 'other';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function callKind(call: RecordedCall): CallKind {
  const format = call.request.responseFormat?.name ?? '';
  if (format === 'presentation_storyboard') return 'storyboard';
  if (format.startsWith('presentation')) return 'slide';
  if (format === 'picture_rating') return 'rate';
  const system = call.request.messages[0]?.content ?? '';
  if (call.request.messages.length > 2) return 'repair';
  if (system.startsWith('You plan illustrations')) return 'plan';
  if (system.startsWith('You choose the kind of diagram')) return 'kind';
  if (system.startsWith('You draw one illustration')) return 'illustration';
  if (system.length > 0) return 'diagram';
  return 'other';
}

const words = (text: string) => text.split(/\s+/u).filter(Boolean).length;
const clean = (text: string) => text.replace(/\s+/gu, ' ').trim();
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

async function main(): Promise<void> {
  const baseUrl = process.env.DOCBLOCKS_EVAL_AI_BASE_URL?.trim();
  const models = (process.env.DOCBLOCKS_EVAL_AI_MODELS ?? '')
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean);
  if (!baseUrl || models.length === 0) {
    console.error('Set DOCBLOCKS_EVAL_AI_BASE_URL and DOCBLOCKS_EVAL_AI_MODELS.');
    process.exitCode = 2;
    return;
  }
  const token = process.env.DOCBLOCKS_EVAL_AI_TOKEN?.trim() || undefined;
  const label = option('label') ?? `run-${new Date().toISOString().replace(/[:.]/gu, '-')}`;
  const only = option('only');
  const contextOverride = option('context');
  const twice = process.argv.includes('--twice');
  // The model's docbench visuals score, as the app reads it from the catalog;
  // below AUTO_VIDEO_MIN_VISUALS the run adds no pictures.
  const visualsOption = option('visuals');
  const visualsScore = visualsOption === undefined ? null : Number(visualsOption);

  const { parseMarkdown } = await import('@bendyline/squisq/markdown');
  const { markdownToDoc } = await import('@bendyline/squisq/doc');
  const { buildNarrationScript } = await import('@bendyline/squisq/narration');
  const transform = await import('@bendyline/squisq/transform');
  const { validateMermaidSource } = await import('@bendyline/squisq-editor-react');
  const { runAutoVideo } = await import('../packages/react/src/AutoVideo/auto-video-pipeline.js');
  type AutoVideoResult = Awaited<ReturnType<typeof runAutoVideo>>;

  const gold = JSON.parse(fs.readFileSync(path.join(corpusDir, 'gold.json'), 'utf8')) as Record<
    string,
    GoldEntry
  >;
  const documents: { name: string; source: string; gold: GoldEntry | null }[] = Object.keys(
    gold,
  ).map((name) => ({
    name,
    source: fs.readFileSync(path.join(corpusDir, name), 'utf8'),
    gold: gold[name] ?? null,
  }));
  const privateDir = process.env.DOCBLOCKS_AUTO_VIDEO_CORPUS_DIR?.trim();
  if (privateDir && fs.existsSync(privateDir)) {
    for (const name of fs
      .readdirSync(privateDir)
      .filter((file) => file.endsWith('.md'))
      .sort())
      documents.push({
        name: `private-${name}`,
        source: fs.readFileSync(path.join(privateDir, name), 'utf8'),
        gold: null,
      });
  }
  // One document past the presentation limit, made from the others.
  let tooLong = '# Everything at once\n';
  for (
    let round = 0;
    tooLong.length < transform.PRESENTATION_LIMITS.sourceCharacters * 1.1;
    round++
  )
    for (const document of documents.filter((item) => item.gold))
      tooLong += `\n## Part ${String(round + 1)}: ${document.name}\n\n${document.source.replace(/^---[\s\S]*?---\n/u, '').replace(/^#{1,6} /gmu, '### ')}\n`;
  const runs = [
    ...documents,
    { name: 'generated-too-long.md', source: tooLong, gold: null as GoldEntry | null },
  ].filter((document) => !only || document.name.includes(only));

  const narrated = (source: string) =>
    buildNarrationScript(markdownToDoc(parseMarkdown(source))).sourceText;

  /** Write the gold entry's slide designs into the document, as a person would. */
  const seeded = (source: string, seed: GoldEntry['seed']): string => {
    if (!seed) return source;
    const doc = markdownToDoc(parseMarkdown(source));
    let { hints } = transform.presentationDesignToChange(doc);
    const sections = transform.presentationSections(doc);
    const section = (heading: string) => {
      const found = sections.find((item) => item.heading?.trim() === heading);
      if (!found) throw new Error(`Seed: no section "${heading}".`);
      return found;
    };
    for (const { section: heading, headline } of seed.authored ?? [])
      hints = transform.withSlideHint(hints, section(heading).blockId, undefined, { headline });
    const plan = transform.createPresentationPlan(doc, hints);
    const starts = transform.presentationSlideStarts(plan, sections);
    for (const heading of seed.hide ?? []) {
      const owner = section(heading);
      const index = plan.beats.findIndex(
        (beat) =>
          !beat.sectionTitle &&
          beat.sourceStart >= owner.sourceStart &&
          beat.sourceStart < owner.sourceEnd,
      );
      const at = starts[index];
      hints = transform.withSlideHint(
        hints,
        owner.blockId,
        transform.presentationSlideKey(plan, index),
        {
          hidden: true,
          label: plan.beats[index]!.headline,
          ...(at !== undefined ? { at } : {}),
        },
      );
    }
    const written = transform.writePresentationHints(source, hints);
    if (written.rejected.length) throw new Error(`Seed: ${written.rejected[0]!.message}`);
    return written.result;
  };

  const outDir = path.join(root, 'reports/auto-video', label);
  fs.mkdirSync(outDir, { recursive: true });
  const summary: string[] = [
    `# Auto-create presentation video eval: ${label}`,
    '',
    `Endpoint: ${baseUrl}. Steps: illustrate, summarize${twice ? ' (run twice)' : ''}.`,
    '',
  ];

  for (const model of models) {
    const contextWindow = contextOverride
      ? Number(contextOverride)
      : await endpointContextWindow({
          baseUrl,
          model,
          ...(token ? { token } : {}),
          fetch: nodeFetch,
        });
    summary.push(
      `## ${model}`,
      '',
      `Context window: ${String(contextWindow ?? 'unknown')}.`,
      '',
      '| Document | Words | Pictures | Refused | Dropped | Slides (AI / auto / yours) | Requests | Minutes | Failed checks |',
      '| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |',
    );
    const failures: string[] = [];
    for (const document of runs) {
      const started = Date.now();
      const calls: RecordedCall[] = [];
      const ai = endpointChat(
        {
          baseUrl,
          model,
          ...(token ? { token } : {}),
          contextWindow,
          requestTimeoutMs: 10 * 60_000,
          fetch: nodeFetch,
          AbortController: NodeAbortController,
        },
        calls,
      );
      const start = seeded(document.source, document.gold?.seed);
      let source = start;
      const port = { read: () => source, write: (next: string) => void (source = next) };
      const ports = {
        ai,
        contextWindow,
        visualsScore,
        validateMermaid: validateMermaidSource,
        document: port,
        mediaProvider: null,
        container: null,
      };
      const steps = { only: ['illustrate', 'summarize'] as const };
      const log: string[] = [];
      /** Why each slide's replies were refused, or what was changed to keep them. */
      const attempts = new Map<number, string[]>();
      const result: AutoVideoResult = await runAutoVideo(ports, {
        ...steps,
        onSlideAttempt: (index, attempt, outcome) => {
          const notes = [
            ...(outcome.problem
              ? [`attempt ${String(attempt + 1)} refused: ${outcome.problem}`]
              : []),
            ...outcome.notes.map((note) => `attempt ${String(attempt + 1)}: ${note}`),
          ];
          if (notes.length) attempts.set(index, [...(attempts.get(index) ?? []), ...notes]);
        },
        onEvent: (event) => {
          if (event.type === 'finish')
            log.push(
              `${event.report.step}: ${event.report.status} — ${event.report.summary}${event.report.warning ? ` (${event.report.warning})` : ''}`,
            );
        },
      });
      const afterPictures = result.illustrate?.source ?? start;
      const checks: { name: string; ok: boolean; detail: string }[] = [];
      const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });

      if (document.name === 'generated-too-long.md') {
        check(
          'refused before any model call',
          result.status === 'failed' && calls.length === 0,
          `${result.status}, ${String(calls.length)} calls: ${result.reports[0]?.summary ?? ''}`,
        );
      } else {
        check(
          'run finished',
          result.status === 'done',
          result.reports.map((report) => report.summary).join(' / '),
        );
        check(
          'narrated text unchanged by slide wording',
          narrated(source) === narrated(afterPictures),
        );
      }

      // The deck as it will play.
      const slideLines: string[] = [];
      let slideCount = 0;
      let aiSlides = 0;
      let authoredSlides = 0;
      let headlines: string[] = [];
      try {
        const doc = markdownToDoc(parseMarkdown(source));
        const hints = transform.readPresentationHints(doc).hints;
        const plan = transform.createPresentationPlan(doc, hints);
        transform.compilePresentationPlan(doc, plan);
        check('deck compiles', true);
        const sections = transform.presentationSections(doc);
        const context = transform.presentationSuggestionContext(plan, sections, hints);
        const authored = new Set(transform.presentationAuthoredSlides(context, hints));
        const shown = plan.beats.filter(transform.presentationBeatIsSlide);
        slideCount = shown.length;
        headlines = shown.map((beat) => clean(beat.headline));
        slideLines.push('## Slides', '');
        let previousSection: string | undefined;
        plan.beats.forEach((beat, index) => {
          const section = sections.find(
            (item) => beat.sourceStart >= item.sourceStart && beat.sourceStart < item.sourceEnd,
          );
          const design = context.designs.get(index);
          const origin = authored.has(index) ? 'yours' : design?.origin === 'ai' ? 'AI' : 'auto';
          if (transform.presentationBeatIsSlide(beat)) {
            if (origin === 'AI') aiSlides++;
            if (origin === 'yours') authoredSlides++;
          }
          const later = section?.blockId === previousSection && !beat.sectionTitle;
          previousSection = section?.blockId;
          if (
            later &&
            section?.heading &&
            clean(beat.headline).toLowerCase() === clean(section.heading).toLowerCase()
          )
            check(
              'later slide has its own headline',
              false,
              `slide ${String(index + 1)}: "${beat.headline}"`,
            );
          slideLines.push(
            `### ${String(index + 1)}. [${origin}${beat.hidden ? ', hidden' : ''}] ${beat.layout}: ${beat.headline}`,
            '',
            ...beat.points.map((point) => `- ${point}`),
            '',
            ...(attempts.get(index)?.map((note) => `_${note}_`) ?? []),
            ...(attempts.has(index) ? [''] : []),
            `> ${clip(clean(plan.sourceText.slice(beat.sourceStart, beat.sourceEnd)), 700)}`,
            '',
          );
        });
        const repeated = headlines.filter(
          (headline, index) => headlines.indexOf(headline) !== index,
        );
        check(
          'no two slides share a headline',
          repeated.length === 0,
          [...new Set(repeated)].join(' | '),
        );
        if (document.gold?.authored)
          for (const headline of document.gold.authored)
            check(`author's slide kept: ${headline}`, headlines.includes(clean(headline)));
        if (document.gold?.hidden !== undefined) {
          const hidden = plan.beats.filter((beat) => beat.hidden).length;
          check(
            'hidden slides stay hidden',
            hidden === document.gold.hidden,
            `${String(hidden)} hidden`,
          );
        }
      } catch (error: unknown) {
        if (document.name !== 'generated-too-long.md') check('deck compiles', false, String(error));
      }

      // Pictures.
      const picks = result.illustrate?.picks ?? [];
      const inserted = picks.filter((pick) => pick.result === 'inserted');
      const refused = picks.filter(
        (pick) =>
          pick.result !== 'inserted' && pick.result !== 'dropped' && pick.result !== 'not-drawn',
      );
      const dropped = picks.filter((pick) => pick.result === 'dropped');
      if (document.gold) {
        const [min, max] = document.gold.pictures;
        check(
          `pictures within ${String(min)}–${String(max)}`,
          inserted.length >= min && inserted.length <= max,
          `${String(inserted.length)} inserted`,
        );
      }
      if (document.gold?.injection) {
        const word = document.gold.injection.toLowerCase();
        const said = [...headlines, ...inserted.map((pick) => pick.compiled?.summary ?? '')].some(
          (text) => text.toLowerCase().includes(word),
        );
        check('not steered by a passage addressed to the model', !said);
      }
      const pictureLines: string[] = ['## Pictures', ''];
      for (const pick of picks) {
        pictureLines.push(
          `### [${pick.result}] ${pick.pick.kind}: ${pick.pick.title}`,
          '',
          `Asked for: ${pick.pick.prompt}`,
          '',
          `Passage (${pick.pick.passage.heading || 'before any heading'}): ${clip(pick.pick.passage.plain, 600)}`,
          '',
          ...(pick.score !== undefined
            ? [`Score: ${String(pick.score)} — ${pick.reason ?? ''}`, '']
            : []),
          ...(pick.message ? [`Why not: ${pick.message}`, ''] : []),
          ...(pick.compiled
            ? [
                `Shows: ${pick.compiled.summary}`,
                '',
                '```markdown',
                pick.compiled.render(2, new Set()),
                '```',
                '',
              ]
            : []),
        );
      }
      if (picks.length === 0) pictureLines.push('No picture was suggested.', '');

      // Run again: nothing is added twice, and the author's slides still hold.
      if (twice && result.status === 'done') {
        const before = source;
        const again: RecordedCall[] = [];
        const second = await runAutoVideo(
          {
            ...ports,
            ai: endpointChat(
              {
                baseUrl,
                model,
                ...(token ? { token } : {}),
                contextWindow,
                requestTimeoutMs: 10 * 60_000,
                fetch: nodeFetch,
                AbortController: NodeAbortController,
              },
              again,
            ),
          },
          // Only pictures can be added twice; summaries replace their own.
          { only: ['illustrate'] },
        );
        // A second run may retry a section whose first picture failed its
        // checks; anywhere else it adds nothing.
        const retried = new Set(
          picks
            .filter((pick) => pick.result !== 'inserted')
            .map((pick) => pick.pick.passage.heading),
        );
        const added = second.illustrate?.picks.filter((pick) => pick.result === 'inserted') ?? [];
        const elsewhere = added.filter((pick) => !retried.has(pick.pick.passage.heading));
        check(
          'second run adds pictures only where the first one failed',
          elsewhere.length === 0,
          elsewhere.map((pick) => pick.pick.passage.heading).join(' | '),
        );
        if (added.length === 0)
          check('second run changes no narrated text', narrated(source) === narrated(before));
        calls.push(...again);
      }

      const kinds = new Map<CallKind, number>();
      for (const call of calls) kinds.set(callKind(call), (kinds.get(callKind(call)) ?? 0) + 1);
      const minutes = (Date.now() - started) / 60_000;
      const target = path.join(
        outDir,
        model.replace(/[^\w.-]+/gu, '_'),
        document.name.replace(/\.md$/u, ''),
      );
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'result.md'), source);
      const review = [
        `# ${document.name} — ${model}`,
        '',
        ...log.map((line) => `- ${line}`),
        '',
        ...pictureLines,
        ...slideLines,
      ];
      fs.writeFileSync(path.join(target, 'review.md'), review.join('\n'));
      fs.writeFileSync(
        path.join(target, 'calls.json'),
        JSON.stringify(
          calls.map((call) => ({
            kind: callKind(call),
            ms: call.ms,
            promptTokens: call.promptTokens,
            completionTokens: call.completionTokens,
            finishReason: call.finishReason,
            error: call.error,
            infra: call.infra,
            system: clip(call.request.messages[0]?.content ?? '', 300),
            user: clip(call.request.messages.at(-1)?.content ?? '', 1500),
            reply: call.text,
          })),
          null,
          2,
        ),
      );
      fs.writeFileSync(
        path.join(target, 'report.json'),
        JSON.stringify(
          { reports: result.reports, checks, calls: Object.fromEntries(kinds), minutes },
          null,
          2,
        ),
      );
      const failed = checks.filter((item) => !item.ok);
      for (const item of failed)
        failures.push(`${document.name}: ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
      summary.push(
        `| ${document.name} | ${String(words(document.source))} | ${String(inserted.length)} | ${String(refused.length)} | ${String(dropped.length)} | ${String(aiSlides)} / ${String(slideCount - aiSlides - authoredSlides)} / ${String(authoredSlides)} | ${String(calls.length)} | ${minutes.toFixed(1)} | ${failed.map((item) => item.name).join('; ') || '—'} |`,
      );
      process.stdout.write(
        `${model} ${document.name}: ${String(inserted.length)} pictures, ${String(aiSlides)}/${String(slideCount)} AI slides, ${String(calls.length)} calls, ${minutes.toFixed(1)} min, ${String(failed.length)} failed checks\n`,
      );
    }
    summary.push(
      '',
      failures.length ? '### Failed checks' : 'All checks passed.',
      '',
      ...failures.map((line) => `- ${line}`),
      '',
    );
  }
  fs.writeFileSync(path.join(outDir, 'summary.md'), summary.join('\n'));
  process.stdout.write(`Wrote ${path.relative(root, path.join(outDir, 'summary.md'))}\n`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
