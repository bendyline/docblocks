import { expect } from 'chai';
import type {
  AiChatCompletion,
  AiChatRequest,
  AiResult,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { buildNarrationScript } from '@bendyline/squisq/narration';
import { MemoryContentContainer } from '@bendyline/squisq/storage';
import { createPresentationPlan, readPresentationHints } from '@bendyline/squisq/transform';
import { validateMermaidSource } from '@bendyline/squisq-editor-react';

import {
  runAutoVideo,
  type AutoVideoEvent,
  type AutoVideoPorts,
} from '../src/AutoVideo/auto-video-pipeline.js';
import {
  planningWindows,
  segmentPassages,
} from '@bendyline/docblocks-engine/ai/illustrate-passages';
import { unattendedProblem } from '@bendyline/docblocks-engine/ai/illustrate-pipeline';
import { illustrateDocument } from '../src/Ai/headless-api.js';
import type { PlanPick } from '@bendyline/docblocks-engine/ai/illustrate-prompts';
import type {
  DocumentNarration,
  GenerateNarrationOptions,
} from '../src/Speech/generate-narration.js';

const DOC = `# Launch plan

The launch plan explains how a new feature reaches every customer, and who looks after each part of it.

## Rollout

The rollout happens in stages. First the team drafts the plan, then a manager reviews it, and next the
launch is announced. Finally the team measures adoption and repeats the review.

## Support

Support answers questions in the help centre during the first week, and writes down what customers ask most.
`;

const PLAN_REPLY = (passageId: string) =>
  JSON.stringify([
    {
      passage: passageId,
      kind: 'steps',
      title: 'How the rollout runs',
      show: 'The stages in order',
    },
  ]);
const STEPS_REPLY =
  '{"steps":[{"label":"Draft plan"},{"label":"Manager reviews"},{"label":"Launch announced"}]}';
const SCORE_REPLY = (score: number) =>
  JSON.stringify({ fits: true, central: true, faithful: true, reason: 'It helps.', score });

/** What a request is: an Illustrate plan, a drawing, its score, a slide storyboard, or one slide. */
function requestKind(request: AiChatRequest): 'plan' | 'draw' | 'rate' | 'storyboard' | 'slide' {
  const system = request.messages[0]?.content ?? '';
  if (system.startsWith('You plan illustrations')) return 'plan';
  if (request.responseFormat?.name === 'picture_rating') return 'rate';
  try {
    const user = JSON.parse(request.messages.at(-1)?.content ?? '') as Record<string, unknown>;
    if ('current' in user) return 'slide';
    return 'storyboard';
  } catch {
    return 'draw';
  }
}

/**
 * A model that plans one picture (or what `plan` answers), draws it, scores
 * it (80 unless `rate` says otherwise), and words each slide as it was shown.
 */
function scriptedAi(
  options: {
    readonly plan?: (request: AiChatRequest) => string;
    readonly rate?: (request: AiChatRequest) => string;
  } = {},
) {
  const requests: AiChatRequest[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const answer = (request: AiChatRequest): string => {
    switch (requestKind(request)) {
      case 'plan': {
        if (options.plan) return options.plan(request);
        const id = /<passage id="(P\d+)" section="Rollout"/u.exec(
          request.messages.at(-1)?.content ?? '',
        )?.[1];
        return id ? PLAN_REPLY(id) : '[]';
      }
      case 'draw':
        return STEPS_REPLY;
      case 'rate':
        return options.rate ? options.rate(request) : SCORE_REPLY(80);
      case 'storyboard':
        return '{}';
      case 'slide':
        return JSON.stringify(
          (JSON.parse(request.messages.at(-1)!.content) as { current: unknown }).current,
        );
    }
  };
  const api = {
    chat(request: AiChatRequest) {
      requests.push(request);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      let cancel: () => void = () => undefined;
      const done = new Promise<AiResult<AiChatCompletion>>((resolve) => {
        const timer = setTimeout(() => {
          inFlight--;
          resolve({
            ok: true,
            value: { text: answer(request), finishReason: 'stop', model: 'm', usage: null },
          });
        }, 1);
        cancel = () => {
          clearTimeout(timer);
          inFlight--;
          resolve({
            ok: true,
            value: { text: '', finishReason: 'cancelled', model: 'm', usage: null },
          });
        };
      });
      return { done, cancel: () => cancel() };
    },
  } as Pick<DocBlocksHostAiAPI, 'chat'>;
  return { api, requests, maxInFlight: () => maxInFlight };
}

/** The open document, as the dialog's editor would hold it. */
function documentPort(initial: string) {
  let source = initial;
  const writes: string[] = [];
  return {
    port: {
      read: () => source,
      write: (next: string) => {
        source = next;
        writes.push(next);
      },
    },
    writes,
    get source() {
      return source;
    },
  };
}

function ports(
  ai: Pick<DocBlocksHostAiAPI, 'chat'>,
  document: AutoVideoPorts['document'],
  extra: Partial<AutoVideoPorts> = {},
): AutoVideoPorts {
  return {
    ai,
    contextWindow: 32_768,
    validateMermaid: validateMermaidSource,
    document,
    mediaProvider: null,
    container: null,
    ...extra,
  };
}

const narratedText = (source: string) =>
  buildNarrationScript(markdownToDoc(parseMarkdown(source))).sourceText;

describe('runAutoVideo', () => {
  it('illustrates, then words every slide, with model calls one at a time', async () => {
    const ai = scriptedAi();
    const doc = documentPort(DOC);
    const events: AutoVideoEvent[] = [];
    const result = await runAutoVideo(ports(ai.api, doc.port), {
      only: ['illustrate', 'summarize'],
      onEvent: (event) => events.push(event),
    });
    expect(result.status).to.equal('done');
    expect(result.reports.map((report) => [report.step, report.status])).to.deep.equal([
      ['illustrate', 'done'],
      ['summarize', 'done'],
    ]);
    expect(ai.maxInFlight()).to.equal(1);
    // The picture went in, after the rollout passage.
    expect(result.illustrate?.picks.map((pick) => pick.result)).to.deep.equal(['inserted']);
    expect(doc.source).to.contain('Draft plan');
    // The drawing is shown on the rollout section's slide, not as a slide of
    // its own that would last only as long as its title is read.
    expect(doc.source).to.match(/\{\[drawing[^\]]*slideLayout=feature/u);
    const deck = createPresentationPlan(
      markdownToDoc(parseMarkdown(doc.source)),
      readPresentationHints(markdownToDoc(parseMarkdown(doc.source))).hints,
    );
    expect(deck.beats.some((beat) => beat.layout === 'feature')).to.equal(true);
    // The deck is Custom, and its slides are AI summaries.
    expect(doc.source).to.match(/squisq-transform: dynamic-slides/u);
    const hints = readPresentationHints(markdownToDoc(parseMarkdown(doc.source))).hints;
    const saved = hints.blocks.flatMap((block) => block.slides ?? []);
    expect(saved.length).to.be.greaterThan(0);
    expect(saved.every((slide) => slide.origin === 'ai')).to.equal(true);
    expect(result.slides?.refined).to.equal(saved.length);
    // Summaries are never narrated: wording the slides left the narrated text as it was.
    const afterPictures = result.illustrate!.source;
    expect(narratedText(doc.source)).to.equal(narratedText(afterPictures));
    expect(events[0]).to.deep.equal({ type: 'start', step: 'illustrate' });
  });

  it('adds no picture twice when run again', async () => {
    const first = documentPort(DOC);
    await runAutoVideo(ports(scriptedAi().api, first.port), { only: ['illustrate'] });
    expect(
      segmentPassages(first.source, { skipIllustratedSections: true }).some(
        (passage) => passage.heading === 'Rollout',
      ),
    ).to.equal(false);

    const again = scriptedAi();
    const second = documentPort(first.source);
    const result = await runAutoVideo(ports(again.api, second.port), { only: ['illustrate'] });
    expect(result.illustrate?.picks).to.deep.equal([]);
    expect(second.source).to.equal(first.source);
  });

  it('fails before any model call when the document cannot become a deck', async () => {
    const ai = scriptedAi();
    const result = await runAutoVideo(ports(ai.api, documentPort('---\ntitle: Empty\n---\n').port));
    expect(result.status).to.equal('failed');
    expect(result.resumeFrom).to.equal('illustrate');
    expect(result.reports[0]?.summary).to.match(/Add some text/u);
    expect(ai.requests).to.have.length(0);
  });

  it('sets the chosen theme first', async () => {
    const doc = documentPort(DOC);
    await runAutoVideo(ports(scriptedAi().api, doc.port), {
      themeId: 'warm-earth',
      only: ['illustrate'],
    });
    expect(doc.source.startsWith('---\nsquisq-theme: warm-earth\n---\n')).to.equal(true);
  });

  it('stops partway, keeps what finished, and resumes from the step it stopped in', async () => {
    const controller = new AbortController();
    const ai = scriptedAi();
    const doc = documentPort(DOC);
    const stopped = await runAutoVideo(ports(ai.api, doc.port), {
      only: ['illustrate', 'summarize'],
      signal: controller.signal,
      // Stop once two slides have been worded.
      onEvent: (event) => {
        if (event.type === 'progress' && event.step === 'summarize' && event.done === 2)
          controller.abort();
      },
    });
    expect(stopped.status).to.equal('stopped');
    expect(stopped.resumeFrom).to.equal('summarize');
    expect(doc.source).to.contain('Draft plan');
    const kept = stopped.slides?.refined ?? 0;
    expect(kept).to.be.at.least(1);
    expect(kept).to.be.below(stopped.slides?.slides ?? 0);
    expect(
      readPresentationHints(markdownToDoc(parseMarkdown(doc.source))).hints.blocks.flatMap(
        (block) => block.slides ?? [],
      ),
    ).to.have.length(kept);

    const resumed = scriptedAi();
    const result = await runAutoVideo(ports(resumed.api, doc.port), {
      from: 'summarize',
      only: ['illustrate', 'summarize'],
    });
    expect(result.status).to.equal('done');
    expect(resumed.requests.some((request) => requestKind(request) === 'plan')).to.equal(false);
  });

  describe('narration', () => {
    const container = new MemoryContentContainer();
    const narrationPorts = (
      narration: AutoVideoPorts['narration'],
      doc = documentPort(DOC),
    ): AutoVideoPorts =>
      ports(scriptedAi().api, doc.port, {
        synthesize: () => {
          throw new Error('not used');
        },
        mediaProvider: { addMedia: async (name: string) => name } as never,
        container,
        narration,
      });
    const existing = (take: DocumentNarration) => async () => take;

    it('keeps a recorded take that still fits the text', async () => {
      let generated = 0;
      const result = await runAutoVideo(
        narrationPorts({
          read: existing({ recorded: true, voice: null, fits: true }),
          generate: async () => {
            generated++;
            return { durationSec: 1, voice: 'af_heart' };
          },
        }),
        { only: ['narrate'], voice: 'af_heart' },
      );
      expect(result.reports[0]?.status).to.equal('skipped');
      expect(result.narration?.reused).to.equal(true);
      expect(generated).to.equal(0);
    });

    it('keeps a generated take made with the chosen voice, and remakes it for another voice', async () => {
      const voices: (string | undefined)[] = [];
      const narration = {
        read: existing({ recorded: false, voice: 'af_heart', fits: true }),
        generate: async (options: GenerateNarrationOptions) => {
          voices.push(options.voice);
          return { durationSec: 75, voice: options.voice ?? null };
        },
      };
      const same = await runAutoVideo(narrationPorts(narration), {
        only: ['narrate'],
        voice: 'af_heart',
      });
      expect(same.reports[0]?.status).to.equal('skipped');
      const other = await runAutoVideo(narrationPorts(narration), {
        only: ['narrate'],
        voice: 'am_adam',
      });
      expect(other.reports[0]).to.include({ status: 'done', summary: 'Narrated 1 min 15 s.' });
      expect(voices).to.deep.equal(['am_adam']);
    });

    it('remakes a take whose text no longer matches', async () => {
      let generated = 0;
      await runAutoVideo(
        narrationPorts({
          read: existing({ recorded: true, voice: null, fits: false }),
          generate: async () => {
            generated++;
            return { durationSec: 3, voice: 'af_heart' };
          },
        }),
        { only: ['narrate'], voice: 'af_heart' },
      );
      expect(generated).to.equal(1);
    });

    it('fails the run at narration, so it can resume there', async () => {
      const result = await runAutoVideo(
        narrationPorts({
          read: async () => null,
          generate: async () => {
            throw new Error('The voice model could not be loaded.');
          },
        }),
        { only: ['narrate', 'video'] },
      );
      expect(result.status).to.equal('failed');
      expect(result.resumeFrom).to.equal('narrate');
      expect(result.reports).to.have.length(1);
      expect(result.reports[0]?.summary).to.equal('The voice model could not be loaded.');
    });

    it('needs a folder to save narration in', async () => {
      const result = await runAutoVideo(
        ports(scriptedAi().api, documentPort(DOC).port, { synthesize: () => ({}) as never }),
        { only: ['narrate'] },
      );
      expect(result.reports[0]?.summary).to.match(/Save the document in a folder/u);
    });
  });
});

describe('planning a long document in windows', () => {
  /** A section whose three paragraphs each carry a cue a picture could show. */
  const cued = (index: number) =>
    [
      `## Part ${String(index)}`,
      '',
      `In 2019 the team began part ${String(index)}, in 2021 it grew, and in 2023 it was finished on time.`,
      '',
      `First the plan for part ${String(index)} is drafted, then a manager reviews it, and finally it ships.`,
      '',
      `Part ${String(index)} cost 120 dollars in March, 340 dollars in April and 560 dollars in May overall.`,
    ].join('\n');

  it('keeps a short document in one window and splits a long one by sections', () => {
    const short = segmentPassages([cued(1), cued(2)].join('\n\n'));
    expect(planningWindows(short)).to.have.length(1);
    const long = segmentPassages(Array.from({ length: 6 }, (_, i) => cued(i + 1)).join('\n\n'));
    const windows = planningWindows(long);
    expect(windows.length).to.equal(3);
    // Whole sections stay together, and every passage is planned exactly once.
    for (const window of windows) {
      const sections = new Set(window.map((passage) => passage.section));
      expect(window.length).to.equal(sections.size * 3);
    }
    expect(windows.flat().length).to.equal(long.length);
  });

  it('asks the planner once per window', async () => {
    const ai = scriptedAi();
    const source = Array.from({ length: 6 }, (_, i) => cued(i + 1)).join('\n\n');
    await illustrateDocument({
      ai: ai.api,
      source,
      title: 'Parts',
      contextWindow: 32_768,
      validateMermaid: validateMermaidSource,
    });
    expect(ai.requests.filter((request) => requestKind(request) === 'plan')).to.have.length(3);
  });
});

describe('ideas drawn with no one reviewing them', () => {
  const pick = (kind: PlanPick['kind'], text: string, heading = 'Section'): PlanPick => {
    const passage = segmentPassages(`## ${heading}\n\n${text}\n`, { everyBlock: true })[0]!;
    return { passage, kind, title: 'Picture', prompt: '' };
  };

  it('draws a timeline only from dates the passage states', () => {
    expect(
      unattendedProblem(
        pick('timeline', 'In February we allocate plots. In March we hold the first work day.'),
      ),
    ).to.equal(null);
    expect(
      unattendedProblem(
        pick('timeline', 'The town was founded in 1792 and grew by 1810 to two hundred.'),
      ),
    ).to.equal(null);
    expect(
      unattendedProblem(
        pick(
          'timeline',
          'A plot left for six weeks is inspected, and after two more weeks it is reallocated.',
        ),
      ),
    ).to.match(/needs dates/u);
  });

  it('draws a shape only when the passage says its ideas have it', () => {
    expect(
      unattendedProblem(
        pick(
          'cycle',
          'The compost is turned, cured and spread, and the cycle repeats every three months.',
        ),
      ),
    ).to.equal(null);
    expect(
      unattendedProblem(
        pick(
          'funnel',
          'Choose one book, read it slowly, notice the sentences and argue with the author.',
        ),
      ),
    ).to.match(/does not say its ideas form a funnel/u);
    expect(
      unattendedProblem(
        pick(
          'pyramid',
          'Walkers start with green-tagged dogs and move on to yellow and then orange tags.',
        ),
      ),
    ).to.match(/pyramid/u);
    // Kinds that claim no relationship of their own are left to the other checks.
    expect(
      unattendedProblem(pick('steps', 'Read slowly, pause, then argue with the author.')),
    ).to.equal(null);
  });
});

describe('models that draw diagrams unreliably', () => {
  it('adds no pictures below the docbench visuals threshold, and still makes the slides', async () => {
    const ai = scriptedAi();
    const doc = documentPort(DOC);
    const result = await runAutoVideo(ports(ai.api, doc.port, { visualsScore: 50.5 }), {
      only: ['illustrate', 'summarize'],
    });
    expect(result.reports[0]).to.include({ step: 'illustrate', status: 'skipped' });
    expect(ai.requests.some((request) => requestKind(request) === 'plan')).to.equal(false);
    expect(result.reports[1]).to.include({ step: 'summarize', status: 'done' });
    expect(doc.source).not.to.contain('Draft plan');
  });

  it('draws for a model that scores well, or whose score is not known', async () => {
    for (const visualsScore of [81.6, null]) {
      const ai = scriptedAi();
      await runAutoVideo(ports(ai.api, documentPort(DOC).port, { visualsScore }), {
        only: ['illustrate'],
      });
      expect(ai.requests.some((request) => requestKind(request) === 'plan')).to.equal(true);
    }
  });
});

describe('scoring each picture before it goes in', () => {
  /** Sections whose rollouts each run in order, so each could be drawn as steps. */
  const rollouts = (count: number) =>
    [
      '# Rollouts',
      '',
      ...Array.from({ length: count }, (_, i) => [
        `## Rollout ${String(i + 1)}`,
        '',
        `The rollout of part ${String(i + 1)} happens in stages. First the team drafts the plan, then a manager reviews it, and next the launch is announced. Finally the team measures adoption.`,
        '',
      ]).flat(),
    ].join('\n');
  /** A planner that suggests steps for every passage it is shown, titled by its section. */
  const planEvery = (request: AiChatRequest) =>
    JSON.stringify(
      [
        ...(request.messages.at(-1)?.content ?? '').matchAll(
          /<passage id="(P\d+)" section="([^"]+)"/gu,
        ),
      ].map(([, passage, section]) => ({
        passage,
        kind: 'steps',
        title: `Steps for ${section!}`,
        show: 'The stages in order',
      })),
    );
  const scoreByTitle = (scores: Record<string, number>) => (request: AiChatRequest) =>
    SCORE_REPLY(
      scores[/^Title: (.+)$/mu.exec(request.messages.at(-1)?.content ?? '')?.[1] ?? ''] ?? 80,
    );

  it('leaves out a picture that scores under 60, and says so', async () => {
    const doc = documentPort(DOC);
    const result = await runAutoVideo(
      ports(scriptedAi({ rate: () => SCORE_REPLY(40) }).api, doc.port),
      { only: ['illustrate'] },
    );
    const [pick] = result.illustrate!.picks;
    expect(pick).to.include({ result: 'dropped', score: 40, reason: 'It helps.' });
    expect(pick?.message).to.match(/scored 40 of 100; a picture needs 60/u);
    expect(doc.source).not.to.contain('Draft plan');
    expect(result.reports[0]?.summary).to.equal('No pictures added. Left out 1 weaker one.');
    expect(result.reports[0]?.warning).to.equal(undefined);
  });

  it('keeps the best-scoring pictures the document has room for', async () => {
    const ai = scriptedAi({
      plan: planEvery,
      rate: scoreByTitle({
        'Steps for Rollout 1': 70,
        'Steps for Rollout 2': 90,
        'Steps for Rollout 3': 65,
        'Steps for Rollout 4': 85,
      }),
    });
    const done = await illustrateDocument({
      ai: ai.api,
      source: rollouts(4),
      title: 'Rollouts',
      contextWindow: 32_768,
      validateMermaid: validateMermaidSource,
      maxPictures: 2,
    });
    if (done.status !== 'done') throw new Error(done.status);
    expect(done.room).to.equal(2);
    expect(done.picks.map((pick) => [pick.pick.title, pick.result, pick.score])).to.deep.equal([
      ['Steps for Rollout 1', 'dropped', 70],
      ['Steps for Rollout 2', 'inserted', 90],
      ['Steps for Rollout 3', 'dropped', 65],
      ['Steps for Rollout 4', 'inserted', 85],
    ]);
    expect(done.picks[0]?.message).to.match(/room for 2 pictures, and others scored higher/u);
    // Every drawn picture was scored, one call at a time.
    expect(ai.requests.filter((request) => requestKind(request) === 'rate')).to.have.length(4);
    expect(ai.maxInFlight()).to.equal(1);
  });

  it('keeps a picture the model could not score, as if it had just passed', async () => {
    const done = await illustrateDocument({
      ai: scriptedAi({ rate: () => 'Looks good to me.' }).api,
      source: DOC,
      title: 'Launch plan',
      contextWindow: 32_768,
      validateMermaid: validateMermaidSource,
    });
    if (done.status !== 'done') throw new Error(done.status);
    expect(done.picks.map((pick) => pick.result)).to.deep.equal(['inserted']);
    expect(done.picks[0]?.score).to.equal(undefined);
  });

  it('looks for no pictures when the document already has as many as it has room for', async () => {
    const ai = scriptedAi();
    const done = await illustrateDocument({
      ai: ai.api,
      source: DOC,
      title: 'Launch plan',
      contextWindow: 32_768,
      validateMermaid: validateMermaidSource,
      maxPictures: 0,
    });
    expect(done).to.deep.include({ status: 'done', room: 0, picks: [], source: DOC });
    expect(ai.requests).to.have.length(0);
  });
});
