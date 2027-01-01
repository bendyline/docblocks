/**
 * The Markdown of a voice note: a heading and the line that makes its
 * recording the document's narration, the same `{[audio … anchor=document]}`
 * line Squisq's recorder and teleprompter write. The top drawer, timings,
 * captions, slideshow and video export then treat it like any recorded take.
 *
 * Nothing marks a document as a voice note. One is simply a document with a
 * narration recording; whether it still waits for its words is read from
 * whether it has any text beyond its heading.
 */

/** Any media annotation line for the `audio` kind, whatever its attributes. */
const AUDIO_ANNOTATION_LINE = /^\{\[audio\s[^\]]*\]\}\s*$/;
/** `anchor=document`, quoted or not, in any attribute order. */
const DOCUMENT_ANCHOR = /(?:^|\s)anchor=(?:"document"|'document'|document)(?=\s|\]|$)/;
/** `src=` quoted (with `\"` escapes) or bare. */
const SRC_ATTRIBUTE = /(?:^|\s)src=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s\]]+))/;

function quoteSrc(path: string): string {
  return /[\s"'\]]/.test(path) ? `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : path;
}

/** The line that makes `src` the document's narration recording. */
export function narrationLine(src: string): string {
  return `{[audio src=${quoteSrc(src)} anchor=document]}`;
}

/** Whether `line` is a document narration line. */
export function isNarrationLine(line: string): boolean {
  const trimmed = line.trim();
  return AUDIO_ANNOTATION_LINE.test(trimmed) && DOCUMENT_ANCHOR.test(trimmed.slice(2, -2));
}

/** The `src` of a narration line, unescaped, or null when it names none. */
export function narrationLineSrc(line: string): string | null {
  if (!isNarrationLine(line)) return null;
  const match = SRC_ATTRIBUTE.exec(line.trim().slice(2, -2));
  if (!match) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? '';
  const src = match[3] !== undefined ? raw : raw.replace(/\\(.)/g, '$1');
  return src || null;
}

/** The frontmatter block's length, including its closing fence and newline, or 0. */
function frontmatterLength(markdown: string): number {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  return match ? match[0].length : 0;
}

/** The first document narration recording the Markdown names, or null. */
export function documentNarrationSrc(markdown: string): string | null {
  for (const line of markdown.slice(frontmatterLength(markdown)).split(/\r?\n/)) {
    const src = narrationLineSrc(line);
    if (src) return src;
  }
  return null;
}

const MEDIA_ONLY_LINE = /^(?:\{\[[^\]]*\]\}|<(?:audio|video)\b[^>]*>(?:\s*<\/(?:audio|video)>)?)$/i;

/**
 * Whether the document holds nothing to read yet: no text beyond headings,
 * media lines and its frontmatter. A voice note is like this until its
 * words are transcribed or typed.
 */
export function hasNoBodyText(markdown: string): boolean {
  return markdown
    .slice(frontmatterLength(markdown))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .every((line) => line === '' || /^#{1,6}(?:\s|$)/.test(line) || MEDIA_ONLY_LINE.test(line));
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * A voice note's file name stem, from when it was recorded in local time:
 * `Voice note 2026-12-03 14.05` (no `:`, which Windows refuses).
 */
export function voiceNoteFileStem(at: Date): string {
  return `Voice note ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(
    at.getHours(),
  )}.${pad(at.getMinutes())}`;
}

/** The note's starting Markdown: its heading and narration line. */
export function voiceNoteMarkdown(heading: string, audioSrc: string): string {
  const title = heading.replace(/\s+/g, ' ').trim() || 'Voice note';
  return `# ${title}\n\n${narrationLine(audioSrc)}\n`;
}

/**
 * Insert Markdown blocks right after the narration line, or at the end when
 * the document has none. Each block becomes its own paragraph.
 */
export function insertAfterNarrationLine(markdown: string, blocks: readonly string[]): string {
  const body = blocks.map((block) => block.trim()).filter(Boolean);
  if (body.length === 0) return markdown;
  const text = body.join('\n\n');
  const start = frontmatterLength(markdown);
  const lines = markdown.slice(start).split('\n');
  const at = lines.findIndex((line) => isNarrationLine(line.replace(/\r$/, '')));
  if (at < 0) {
    const trimmed = markdown.replace(/\s*$/, '');
    return trimmed ? `${trimmed}\n\n${text}\n` : `${text}\n`;
  }
  const before = lines.slice(0, at + 1).join('\n');
  const after = lines
    .slice(at + 1)
    .join('\n')
    .replace(/^\s*\n/, '');
  const rest = after.trim() ? `\n\n${after.replace(/^\n+/, '')}` : '\n';
  return `${markdown.slice(0, start)}${before}\n\n${text}${rest}`;
}

/** A voice note's heading: when it was recorded, in the reader's own words. */
export function voiceNoteHeading(at: Date, locale?: string): string {
  try {
    const when = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(at);
    return `Voice note, ${when}`;
  } catch {
    return `Voice note ${voiceNoteFileStem(at).slice('Voice note '.length)}`;
  }
}
