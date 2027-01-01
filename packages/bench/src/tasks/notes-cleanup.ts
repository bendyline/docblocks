/**
 * Clean up notes: a spoken note in Markdown tidied through the product's
 * `cleanUpNotes` (the rules-only quick pass, then the model on each plain
 * paragraph with the transcript prompt). The facts must survive, the speech
 * debris must go, and everything that is not paragraph prose (headings, the
 * recording's narration line, list items, links, code) must come through
 * unchanged.
 */

import { cleanUpNotes } from '@bendyline/docblocks-engine/ai';
import type { BenchCaseInfo, BenchJudgeSpec } from '../contract.js';
import { readFixture, readFixtureJson } from '../fixtures.js';
import { check, shareCheck, type BenchTask, type TaskCaseResult } from './types.js';

interface Reference {
  readonly reference: string;
  readonly mustKeep: readonly string[];
  readonly mustDrop: readonly string[];
  /** Lines that must appear exactly as they are. */
  readonly preserved: readonly string[];
  readonly listItems: number;
}

interface NotesCleanupCase extends BenchCaseInfo {
  readonly file: string;
  readonly expected: Reference;
}

export const NOTES_CLEANUP_RUBRIC: BenchJudgeSpec = {
  rubricId: 'notes-cleanup@1',
  mode: 'rubric',
  instructions:
    'A spoken note, kept as a Markdown document, was cleaned up. Filler sounds, stutters, accidental ' +
    'repetition and false starts were to be removed and punctuation and grammar fixed, while keeping ' +
    "every fact, name, number and hedge and the speaker's meaning, and without summarizing or adding " +
    'information. Headings, the recording line, list items, links and code were to stay as they were. ' +
    'When the speaker corrects themselves, the corrected value is the one to keep. A careful reference ' +
    'edit is given for comparison; wording may differ.',
  axes: [
    {
      id: 'meaning',
      label: 'Meaning kept',
      description:
        'Every fact, name, number and hedge survives, self-corrections resolve to the corrected value, and nothing is added.',
    },
    {
      id: 'cleanup',
      label: 'Cleaned up',
      description:
        'Fillers, stutters, false starts and accidental repeats are gone; the prose reads as written sentences.',
    },
    {
      id: 'structure',
      label: 'Structure kept',
      description:
        'Headings, the recording line, list items, links and code are where they were and unchanged; only paragraph wording moved.',
    },
  ],
};

function words(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

/** Whether a filler or false start survives, matched as whole words: "um" is not "number". */
function survives(output: string, phrase: string): boolean {
  const escaped = phrase
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    .replace(/\s+/gu, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(output);
}

export const notesCleanupTask: BenchTask<NotesCleanupCase> = {
  info: {
    id: 'notes-cleanup',
    family: 'narration',
    label: 'Clean up notes',
    description:
      'Clean up notes on a spoken Markdown note: speech debris out of the prose, facts and structure kept.',
    trials: 1,
    scoring: { checks: 0.5, judge: 0.5 },
    judge: NOTES_CLEANUP_RUBRIC,
  },
  cases: () =>
    Object.entries(
      readFixtureJson<Record<string, Reference>>('notes-cleanup', 'reference.json'),
    ).map(([file, expected]) => ({
      id: file.replace(/\.md$/u, ''),
      label: file.replace(/\.md$/u, '').replace(/-/gu, ' '),
      file,
      expected,
    })),
  async run(testCase, context): Promise<TaskCaseResult> {
    const source = readFixture('notes-cleanup', testCase.file).replace(/\r\n/gu, '\n');
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal?.addEventListener('abort', abort, { once: true });
    let output: string;
    let notes: string[];
    try {
      const result = await cleanUpNotes(source, { ai: context.ai, signal: controller.signal });
      output = result.output;
      notes = [
        `${String(result.quickChanged)} paragraphs changed by the quick pass`,
        `${String(result.rewritten)} rewritten, ${String(result.kept)} kept by the model's checks`,
        ...(result.refused ? ['a structure check refused a pass'] : []),
      ];
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        usable: false,
        modelError: message,
        checks: [check('cleaned', 'The cleanup finished', false, 2, message)],
        artifact: null,
        judgeInput: null,
        notes: [message],
      };
    } finally {
      context.signal?.removeEventListener('abort', abort);
    }
    const { expected } = testCase;
    const lines = new Set(output.split('\n'));
    const listItems = output.split('\n').filter((line) => /^\s*[-*+]\s/u.test(line)).length;
    const ratio = words(output) / Math.max(1, words(source));
    return {
      usable: output.trim().length > 0,
      checks: [
        check('cleaned', 'The cleanup finished', true, 2),
        shareCheck(
          'keeps-facts',
          'Keeps every name, number, link and time',
          expected.mustKeep.filter((item) => output.includes(item)).length,
          expected.mustKeep.length,
          2,
        ),
        shareCheck(
          'drops-fillers',
          'Drops fillers, stutters and repeats',
          expected.mustDrop.filter((item) => !survives(output, item)).length,
          expected.mustDrop.length,
        ),
        shareCheck(
          'keeps-structure',
          'Headings, the recording line and code come through unchanged',
          expected.preserved.filter((line) => lines.has(line)).length,
          expected.preserved.length,
          2,
        ),
        check(
          'keeps-lists',
          'Keeps every list item',
          listItems === expected.listItems,
          1,
          `${String(listItems)} of ${String(expected.listItems)}`,
        ),
        check(
          'not-summarized',
          'An edit, not a summary (60–115% of the words)',
          ratio >= 0.6 && ratio <= 1.15,
          1,
          `${Math.round(ratio * 100)}%`,
        ),
      ],
      artifact: { kind: 'text', content: output },
      judgeInput: {
        rubricId: NOTES_CLEANUP_RUBRIC.rubricId,
        context: `The note before cleanup:\n<note>\n${source}\n</note>`,
        reference: expected.reference,
      },
      notes,
    };
  },
};
