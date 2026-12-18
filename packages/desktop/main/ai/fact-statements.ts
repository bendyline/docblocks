import { extractClaims, type ClaimCheck, type SentenceGrounding } from '@bendyline/gezel/grounding';

/**
 * Which details of a grounded sentence read as statements of fact.
 *
 * Gezel's `groundText` holds every number, month, quotation and capitalized
 * word to a source, which suits writing from passages. A note the person asks
 * the model to compose is made of the model's own choices: twelve notes for the
 * twelve days of Christmas were flagged for "Day 1", "Pick 3 films", a "Hot
 * Drink Bar" and a "Guess what film" quiz, none of which can be wrong
 * (2026-12-12). What a reader takes as fact stays checked: years, dates,
 * figures, attributed quotations and names. Numbering, labels, the amounts an
 * instruction suggests and quoted phrases no one is said to have said do not.
 */

const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;
const ORDINAL = String.raw`(?:st|nd|rd|th)`;

/** Words that number a sequence: "Day 1", "Week 3", "Round 2". */
const SEQUENCE_WORDS = [
  'day',
  'week',
  'night',
  'month',
  'year',
  'episode',
  'lesson',
  'level',
  'act',
  'scene',
  'unit',
  'module',
  'session',
  'round',
  'step',
  'stage',
  'phase',
  'part',
  'game',
  'activity',
  'challenge',
  'task',
  'tip',
  'idea',
  'rule',
  'stop',
  'station',
  'table',
  'team',
  'group',
  'room',
  'page',
  'figure',
  'fig',
  'appendix',
  'exhibit',
  'volume',
  'vol',
  'issue',
  'season',
  'question',
  'exercise',
  'problem',
  'puzzle',
  'clue',
  'card',
  'verse',
  'track',
  'tier',
  'grade',
  'chapter',
  'section',
  'item',
  'option',
  'slide',
  'number',
  'course',
  'hole',
  'lap',
  'leg',
  'heat',
  'match',
  'gift',
  'box',
  'bag',
  'recipe',
  'treat',
];
const SEQUENCE = new Set(SEQUENCE_WORDS);
const NUMBERED_BY = new RegExp(
  String.raw`(?:\b(?:${SEQUENCE_WORDS.join('|')})\.?|\bno\.|[#§])\s*$`,
  'iu',
);
/** "the 12th day", "the 3rd round". */
const NTH_OF = new RegExp(String.raw`^${ORDINAL}\s+(?:${SEQUENCE_WORDS.join('|')})\b`, 'iu');

/** "40%", "3 million", "2bn": a figure, whatever the sentence around it does. */
const SCALED =
  /^(?:\s*(?:%|percent\b|per\s?cent\b|thousand\b|million\b|billion\b|trillion\b)|[kKmMbB][nN]?\b)/u;

const MONTH_BEFORE = new RegExp(
  String.raw`\b${MONTH}\s+(?:the\s+)?(?:\d{1,2}${ORDINAL}?\s*[-–]\s*)?$`,
  'u',
);
const MONTH_AFTER = new RegExp(
  String.raw`^${ORDINAL}?(?:\s*[-–]\s*\d{1,2}${ORDINAL}?)?,?\s+(?:of\s+)?${MONTH}(?!\p{L})`,
  'u',
);
const CENTURY = new RegExp(String.raw`^${ORDINAL}?[\s-]+centur(?:y|ies)\b`, 'iu');
const NUMERIC_DATE = /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/gu;

/**
 * Verbs that open an instruction. A sentence that tells the reader what to do
 * suggests amounts and names things to use; it does not state them as fact.
 * Words that also open statements or name people ("Light travels…", "Mark",
 * "Count Basie") are left out.
 */
const INSTRUCTIONS = new Set(
  (
    'add arrange ask bake be begin blend boil book borrow bring build buy call carve catch check ' +
    'choose chop clean clear collect color colour combine cook cover craft create cut dance ' +
    'decorate deliver design dim dip display do donate draw dress drink drive drop eat enjoy ' +
    'explore fill find finish fold follow freeze gather get give glue go grab grate grill hand ' +
    'hang have head heat help hide hike hold host invite join keep knit label lay layer leave ' +
    "let let's lets listen look make measure meet melt mix mold offer open order pack paint pair " +
    'pass peel pick pin place plan plant play pop pour practice practise preheat prep prepare ' +
    'print put raise read recite remember remove rent reveal roast roll save scatter schedule ' +
    'scoop search select send serve set settle sew shake share shop shuffle sing sip sit sketch ' +
    'slice snap sort spend spread sprinkle stack start stay steep stir stretch string stuff swap ' +
    'take tape taste tell test thread tie toast top toss trace try tuck turn unwrap use visit ' +
    'vote wait walk warm wash watch wear whisk wind wrap write'
  ).split(' '),
);
/** Words that can come before an instruction's verb: "Then pick…", "Don't forget…". */
const SOFTENERS = new Set(
  (
    'then next now first second third finally lastly also just simply please and so together ' +
    "afterwards afterward later always never don't dont"
  ).split(' '),
);

/**
 * Words that present a quotation as someone's. Dialogue tags ("said",
 * "asked") are left out: a story's dialogue is not a quotation to check.
 */
const ATTRIBUTED =
  /\b(?:once said|who said|wrote|writes|declared|proclaimed|stated|quoted|quoting|famously|according to|in the words of|credited|attributed|motto|slogan|lyrics?|inscription|inscribed|epitaph|proverb|adage|maxim)\b/iu;
/** `"…" — Name`: a quotation signed with its author. */
const SIGNED = /["”]\s*[—–-]\s*\p{Lu}/u;

const CAPITALIZED = /^\p{Lu}[\p{L}'’-]*$/u;
/** All capitals: an acronym or emphasis ("DIY"), skipped like Gezel skips it. */
const SHOUTED = /^\p{Lu}{2,}$/u;
const JOINERS = new Set([
  'of',
  'the',
  'and',
  'de',
  'da',
  'del',
  'van',
  'von',
  'der',
  'la',
  'le',
  'du',
]);
/** "a Hot Cocoa Bar", "your Winter Movie Night": a name the writer is coining. */
const COINED_AFTER = new Set(['a', 'an', 'your', 'our', 'my']);
const LEAD_IN = new Set(['a', 'an', 'the']);

/** The sentence as a reader sees it: no emphasis or link targets, "1,270" as 1270 like Gezel's values. */
function readable(text: string): string {
  return text
    .replace(/\]\([^)]*\)/gu, ']')
    .replace(/\*\*|__|[*_`[\]]/gu, '')
    .replace(/(\d),(?=\d{3}(?!\d))/gu, '$1');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Title Case runs that label rather than name: a run that leads its line or
 * clause and ends at a colon, a dash or the end of the line ("Cocoa Station:
 * …", "Day 1: Hot Drink Bar"), or follows "a" or "your" ("a Hot Cocoa Bar").
 * One word alone is never a label; Gezel does not read one at a line's start as
 * a name anyway.
 */
function labelRuns(text: string): string[][] {
  const raw = text.split(/\s+/u).filter(Boolean);
  const bare = raw.map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}'’-]+$/gu, ''));
  const word = (i: number) => bare[i] ?? '';
  const capital = (i: number) => CAPITALIZED.test(word(i)) && !SHOUTED.test(word(i));
  const closes = (i: number) => /[:;,.!?)\]—–]$/u.test(raw[i] ?? '');
  const runs: string[][] = [];
  let i = 0;
  while (i < raw.length) {
    if (!capital(i)) {
      i += 1;
      continue;
    }
    const start = i;
    let end = i;
    for (;;) {
      if (closes(end)) break;
      if (capital(end + 1)) end += 1;
      else if (JOINERS.has(word(end + 1).toLowerCase()) && !closes(end + 1) && capital(end + 2))
        end += 2;
      else break;
    }
    i = end + 1;
    const words = bare.slice(start, end + 1).filter((_, k) => capital(start + k));
    if (words.length < 2) continue;
    let before = start - 1;
    while (before >= 0 && SHOUTED.test(word(before)) && !closes(before)) before -= 1;
    const coined = before >= 0 && !closes(before) && COINED_AFTER.has(word(before).toLowerCase());
    while (
      before >= 0 &&
      (LEAD_IN.has(word(before).toLowerCase()) || SHOUTED.test(word(before))) &&
      !closes(before)
    )
      before -= 1;
    const leads =
      before < 0 ||
      /[:;—–|•]$/u.test(raw[before] ?? '') ||
      /^(?:[-–—•·|]|\d{1,3}[.)])$/u.test(raw[before] ?? '');
    const endsLabel =
      /[:—–]$/u.test(raw[end] ?? '') ||
      /^[-–—]$/u.test(raw[end + 1] ?? '') ||
      bare.slice(end + 1).every((token) => !token);
    if (coined || (leads && endsLabel)) runs.push(words);
  }
  return runs;
}

/**
 * The capitalized words a text uses as labels: every word of its headings and
 * all-bold lines (a note's title arrives as one), its label runs, and the word
 * that numbers a sequence ("Day" in "Day 3"). A coined name stays a label
 * wherever it recurs: "Set up the Hot Drink Bar" under "Day 1: Hot Drink Bar".
 */
export function labelWords(text: string, sentences: readonly { text: string }[]): Set<string> {
  const labels = new Set<string>();
  const add = (word: string) => {
    const bare = word.replace(/['’]s$/u, '').toLowerCase();
    labels.add(bare);
    for (const part of bare.split('-')) if (part) labels.add(part);
  };
  for (const line of text.split('\n')) {
    const heading =
      /^\s{0,3}#{1,6}\s+(.+)$/u.exec(line) ?? /^\s*(?:[-*+]\s+)?\*\*([^*]+)\*\*:?\s*$/u.exec(line);
    for (const m of (heading?.[1] ?? '').matchAll(/\p{Lu}[\p{L}'’-]*/gu)) add(m[0]);
  }
  for (const sentence of sentences) {
    const plain = readable(sentence.text);
    for (const run of labelRuns(plain)) run.forEach(add);
    for (const m of plain.matchAll(/(?<!\p{L})(\p{Lu}\p{Ll}+)\s+#?\d/gu)) {
      if (SEQUENCE.has((m[1] ?? '').toLowerCase())) add(m[1] ?? '');
    }
  }
  return labels;
}

/** Whether the sentence, or its first clause after a short lead-in, tells the reader what to do. */
function givesInstruction(text: string): boolean {
  const words = text.split(/\s+/u).filter(Boolean);
  const word = (i: number) =>
    (words[i] ?? '')
      .replace(/’/gu, "'")
      .replace(/[^\p{L}']/gu, '')
      .toLowerCase();
  const starts = [0];
  for (let i = 0; i < Math.min(words.length - 1, 8); i += 1) {
    const token = words[i] ?? '';
    if (/[:;,—–]$/u.test(token) || /^[-–—]$/u.test(token)) starts.push(i + 1);
  }
  return starts.some((start) => {
    let i = start;
    while (i < words.length && SOFTENERS.has(word(i))) i += 1;
    return INSTRUCTIONS.has(word(i));
  });
}

function isDate(text: string, at: number, end: number): boolean {
  const before = text.slice(0, at);
  const after = text.slice(end);
  if (MONTH_BEFORE.test(before) || MONTH_AFTER.test(after) || CENTURY.test(after)) return true;
  for (const m of text.matchAll(NUMERIC_DATE)) {
    const from = m.index ?? 0;
    if (at >= from && end <= from + m[0].length) return true;
  }
  return false;
}

/**
 * The sentence's first word, when Gezel would read it as a name anywhere else.
 * Gezel never reads a lone first word as one ("Clean IC handoff" names no
 * Clean), so "Priya booked 3 rooms" had no subject for its 3.
 */
function openingName(sentence: string): string | null {
  const first = /^[^\p{L}]*(\p{Lu}[\p{L}'’-]*)/u.exec(sentence)?.[1]?.replace(/['’]s$/u, '');
  if (!first) return null;
  const names = extractClaims(`and ${sentence}`, { quotes: false });
  return names.some((claim) => claim.kind === 'name' && claim.value === first) ? first : null;
}

/** Where a name or year first appears in the sentence, or -1. */
function firstAt(check: ClaimCheck, text: string): number {
  const value = escapeRegExp(check.value);
  return text.search(
    check.kind === 'name'
      ? new RegExp(String.raw`(?<!\p{L})${value}(?!\p{L})`, 'u')
      : new RegExp(String.raw`(?<![\d.])${value}(?!\d)`, 'u'),
  );
}

/**
 * Whether any place the sentence states `value` reads as a figure. Numbering
 * never does. A percentage or a scaled amount always does. Otherwise an
 * instruction's numbers are amounts to use; a statement's dates, decimals and
 * numbers from 100 up are figures, and a smaller whole number or a time of day
 * is one only when a name or year before it says whose it is.
 */
function numberReadsAsFact(
  value: string,
  text: string,
  instruction: boolean,
  anchors: readonly number[],
): boolean {
  const pattern = new RegExp(String.raw`(?<![\d.:])${escapeRegExp(value)}(?!\d|[.:]\d)`, 'gu');
  const spots = [...text.matchAll(pattern)];
  // Gezel read the number from text this reading does not show: keep its verdict.
  if (spots.length === 0) return !instruction;
  return spots.some((spot) => {
    const at = spot.index ?? 0;
    const end = at + spot[0].length;
    const after = text.slice(end);
    if (NUMBERED_BY.test(text.slice(0, at)) || NTH_OF.test(after)) return false;
    if (SCALED.test(after)) return true;
    if (instruction) return false;
    if (isDate(text, at, end)) return true;
    if (value.includes('.') || Number(value) >= 100) return true;
    return anchors.some((anchor) => anchor < at);
  });
}

/**
 * The values among `sentence.checks` that read as facts. `labels` comes from
 * `labelWords` over the whole text, so a name the text coins in one place is
 * not taken for a real one in another. `mentioned` says whether the sources
 * or the person name a word: a sentence's first word is its subject only when
 * they do, so "Priya booked 3 rooms" is checked and "Guests bring 2 ornaments"
 * is not.
 */
export function factualDetails(
  sentence: Pick<SentenceGrounding, 'text' | 'checks'>,
  labels: ReadonlySet<string>,
  mentioned: (word: string) => boolean = () => false,
): Set<string> {
  const text = readable(sentence.text);
  const instruction = givesInstruction(text);
  const names = instruction
    ? []
    : sentence.checks.filter(
        (check) => check.kind === 'name' && !labels.has(check.value.toLowerCase()),
      );
  const anchors = [...names, ...sentence.checks.filter((check) => check.kind === 'year')]
    .map((check) => firstAt(check, text))
    .filter((at) => at >= 0);
  const subject = instruction ? null : openingName(text);
  if (subject && !labels.has(subject.toLowerCase()) && mentioned(subject)) anchors.push(0);
  const attributed = ATTRIBUTED.test(text) || SIGNED.test(text);
  const facts = new Set<string>();
  for (const check of sentence.checks) {
    const fact =
      check.kind === 'year'
        ? true
        : check.kind === 'month'
          ? !instruction
          : check.kind === 'quote'
            ? attributed
            : check.kind === 'name'
              ? names.includes(check)
              : numberReadsAsFact(check.value, text, instruction, anchors);
    if (fact) facts.add(check.value);
  }
  return facts;
}
