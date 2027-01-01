/**
 * What the model is shown when it reads a note: the Markdown source with a
 * line number on every line.
 *
 * Source, not the rendered text the search index holds, so a checklist reads
 * as a checklist and an edit can quote the text it means to change. Numbered,
 * so a long note can be read in parts and a part can be cited by its lines.
 * A read never returns more than the turn has room for: it stops at a whole
 * line and says where the rest is.
 */

/** Room kept for the header and the note about what was left out. */
const FRAME_CHARACTERS = 320;
const OUTLINE_ENTRIES = 24;
const OUTLINE_TITLE_CHARACTERS = 60;

export interface NoteHeading {
  readonly level: number;
  readonly title: string;
  /** 1-based line the heading is on. */
  readonly line: number;
}

/** The note's headings and the lines they sit on, skipping fenced code and frontmatter. */
export function noteOutline(source: string): NoteHeading[] {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  const headings: NoteHeading[] = [];
  let fence: string | null = null;
  let index = 0;
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close > 0) index = close + 1;
  }
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fenced = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
    if (fenced) {
      const marker = fenced[1]![0]!;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u.exec(line);
    if (heading?.[2]) {
      headings.push({
        level: heading[1]!.length,
        title: heading[2].slice(0, OUTLINE_TITLE_CHARACTERS),
        line: index + 1,
      });
    }
  }
  return headings;
}

export interface NoteReadOptions {
  /** 1-based first line; defaults to the start. */
  readonly fromLine?: number;
  /** 1-based last line; defaults to as far as the budget reaches. */
  readonly toLine?: number;
  /** Characters the whole result may take. */
  readonly budgetCharacters: number;
}

export interface NoteRead {
  /** The numbered lines, framed with what they are and what was left out. */
  readonly text: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly totalLines: number;
  /** The plain source of the lines shown, without numbers, for citations. */
  readonly excerpt: string;
  /** True when the read reached the end of the note. */
  readonly complete: boolean;
}

function wholeNumber(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
}

/**
 * One read of `source`, labeled `name`. The range is clamped to the note; a
 * range past its end, or an empty note, reads as such instead of failing.
 */
export function readNote(name: string, source: string, options: NoteReadOptions): NoteRead {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  // A trailing newline is not a line a reader would count.
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const totalLines = lines.length;
  if (totalLines === 0 || (totalLines === 1 && lines[0] === '')) {
    return {
      text: `${name} is empty.`,
      lineStart: 0,
      lineEnd: 0,
      totalLines: 0,
      excerpt: '',
      complete: true,
    };
  }
  const from = Math.min(Math.max(wholeNumber(options.fromLine, 1), 1), totalLines);
  const to = Math.min(Math.max(wholeNumber(options.toLine, totalLines), from), totalLines);
  const room = Math.max(options.budgetCharacters - FRAME_CHARACTERS, 200);
  const numbered: string[] = [];
  let used = 0;
  let last = from - 1;
  for (let line = from; line <= to; line += 1) {
    const text = `${line}: ${lines[line - 1] ?? ''}`;
    // Always at least one line, however long: a read that returns nothing
    // would have the model ask for the same line again.
    if (numbered.length > 0 && used + text.length + 1 > room) break;
    numbered.push(numbered.length === 0 ? text.slice(0, room) : text);
    used += text.length + 1;
    last = line;
  }
  const complete = last >= totalLines;
  const header =
    from === 1 && complete
      ? `${name} (${totalLines} ${totalLines === 1 ? 'line' : 'lines'})`
      : `${name}, lines ${from}-${last} of ${totalLines}`;
  const notes: string[] = [];
  if (last < to || (!complete && options.toLine === undefined)) {
    notes.push(
      `Lines ${last + 1}-${totalLines} are not shown. Read on with from_line=${last + 1}, or search_notes for what you are looking for.`,
    );
  } else if (!complete) {
    notes.push(`The note continues to line ${totalLines}.`);
  }
  const body = `${header}\n${numbered.join('\n')}`;
  if (!complete || from > 1) {
    // Where the rest of the note is, for as many sections as the result has
    // room to name: a cut-off list would point at nothing.
    let left = options.budgetCharacters - body.length - notes.join(' ').length - 40;
    const outline: string[] = [];
    for (const heading of noteOutline(source)) {
      if (heading.line >= from && heading.line <= last) continue;
      const entry = `line ${heading.line} ${'#'.repeat(heading.level)} ${heading.title}`;
      if (outline.length >= OUTLINE_ENTRIES || entry.length + 2 > left) break;
      outline.push(entry);
      left -= entry.length + 2;
    }
    if (outline.length > 0) notes.push(`Other sections: ${outline.join('; ')}`);
  }
  const footer = notes.length > 0 ? `\n[${notes.join(' ')}]` : '';
  return {
    text: `${body}${footer}`,
    lineStart: from,
    lineEnd: last,
    totalLines,
    excerpt: lines.slice(from - 1, last).join('\n'),
    complete,
  };
}
