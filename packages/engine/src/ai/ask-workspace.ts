/**
 * The workspace as Ask's tools see it: the notes there are, their text, and
 * two ways to search them.
 *
 * An interface, not the shell's own objects, so the tools run the same over
 * the open workspace in the app and over a folder of fixtures in a test or
 * the model benchmark. The shell's implementation reads the open note's
 * unsaved text and leaves saved chats out.
 */
import {
  fuzzyMatchTokens,
  fuzzyTokens,
  type WorkspaceIndex,
} from '@bendyline/docblocks/workspace-index';

export interface AskNote {
  /** Workspace path, no leading slash. */
  readonly path: string;
  readonly title: string;
  /** ISO time the file last changed. */
  readonly modified: string;
  readonly words: number;
  readonly tags?: readonly string[];
}

export interface AskHit {
  readonly path: string;
  readonly title: string;
  /** Headings above the passage, outermost first. */
  readonly headings: readonly string[];
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly snippet: string;
}

export interface AskWorkspace {
  /** Names this workspace in citation links. */
  readonly catalogId: string;
  /** Every Markdown note the model may read. Saved chats are never among them. */
  notes(): readonly AskNote[];
  folders(): readonly string[];
  /** A note's Markdown source, as it is now, or null when there is none. */
  read(path: string): Promise<string | null>;
  /** Passages close in meaning; absent while search by meaning is not ready. */
  findByMeaning?(query: string, limit: number): Promise<readonly AskHit[]>;
  /** Lines containing the words. */
  findByWords(query: string, limit: number): Promise<readonly AskHit[]>;
  /** Exact task facts (what is due, overdue, finished), or null when there are none. */
  tasks(): string | null;
  /** How many other notes mention this one by name. */
  mentions(path: string): Promise<number>;
}

export const clean = (path: string) =>
  path
    .trim()
    .replace(/^[\\/]+/u, '')
    .replace(/\\/gu, '/');

const stem = (path: string) =>
  (path.split('/').pop() ?? path).replace(/\.(?:md|markdown|mdown)$/iu, '');

export type NoteLookup =
  | { readonly kind: 'found'; readonly note: AskNote }
  | { readonly kind: 'several'; readonly notes: readonly AskNote[] }
  | { readonly kind: 'none' };

/**
 * The note a model means by `reference`: a path, a file name with or without
 * its extension, or a title. Models seldom give the full path of a note they
 * were only told about, so an exact match is tried first and a close one
 * after; several equally good matches are returned for it to choose from.
 */
export function findNote(notes: readonly AskNote[], reference: string): NoteLookup {
  const wanted = clean(reference).toLowerCase();
  if (!wanted) return { kind: 'none' };
  const exact = notes.filter((note) => note.path.toLowerCase() === wanted);
  if (exact.length === 1) return { kind: 'found', note: exact[0]! };
  const bare = wanted.replace(/\.(?:md|markdown|mdown)$/u, '');
  const named = notes.filter(
    (note) =>
      note.path.toLowerCase().replace(/\.(?:md|markdown|mdown)$/u, '') === bare ||
      stem(note.path).toLowerCase() === bare ||
      note.title.toLowerCase() === bare,
  );
  if (named.length === 1) return { kind: 'found', note: named[0]! };
  if (named.length > 1) return { kind: 'several', notes: named.slice(0, 8) };
  // A right name under a wrong folder: models guess the folder, often the open note's.
  const name = bare.split('/').pop() ?? '';
  if (name && name !== bare) {
    const elsewhere = notes.filter(
      (note) => stem(note.path).toLowerCase() === name || note.title.toLowerCase() === name,
    );
    if (elsewhere.length === 1) return { kind: 'found', note: elsewhere[0]! };
    if (elsewhere.length > 1) return { kind: 'several', notes: elsewhere.slice(0, 8) };
  }
  const tokens = fuzzyTokens(bare.replace(/[/_-]+/gu, ' '));
  const scored = notes
    .map((note) => ({
      note,
      match:
        fuzzyMatchTokens(tokens, note.title) ?? fuzzyMatchTokens(tokens, stem(note.path)) ?? null,
    }))
    .filter((entry) => entry.match !== null)
    .sort((a, b) => b.match!.score - a.match!.score);
  if (scored.length === 0) return { kind: 'none' };
  const best = scored[0]!.match!.score;
  const close = scored.filter((entry) => entry.match!.score === best).map((entry) => entry.note);
  return close.length === 1
    ? { kind: 'found', note: close[0]! }
    : { kind: 'several', notes: scored.slice(0, 8).map((entry) => entry.note) };
}

/** Words too common to make a title's appearance in a message mean anything. */
const NAME_FILLER = new Set(['a', 'an', 'and', 'for', 'in', 'my', 'of', 'on', 'the', 'to']);

function nameWords(text: string): string[] {
  return (
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((word) => !NAME_FILLER.has(word))
      // "todos" and "todo" are the same word to the person asking.
      .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word))
  );
}

/**
 * The notes a message names: those whose title, or file name, is spelled out
 * in it word for word, the most specific first. A turn tells the model about
 * them, because a small model asked about "my Gezel Todo list" does not think
 * to look for a note called Gezel Todo, and answers from the wrong place.
 */
export function notesNamedIn(message: string, notes: readonly AskNote[], limit = 4): AskNote[] {
  const said = new Set(nameWords(message));
  if (said.size === 0) return [];
  const named: Array<{ note: AskNote; words: number }> = [];
  for (const note of notes) {
    let best = 0;
    for (const name of new Set([note.title, stem(note.path)])) {
      const words = nameWords(name);
      // One short word ("Me", "Q3") turns up in messages that mean nothing by it.
      if (words.length === 0 || words.join('').length < 4) continue;
      if (words.every((word) => said.has(word))) best = Math.max(best, words.length);
    }
    if (best > 0) named.push({ note, words: best });
  }
  return named
    .sort((a, b) => b.words - a.words || a.note.path.length - b.note.path.length)
    .slice(0, limit)
    .map((entry) => entry.note);
}

/** The folder a model means by `reference`, by path or by its last name. */
export function findFolder(folders: readonly string[], reference: string): string | null {
  const wanted = clean(reference).replace(/\/+$/u, '').toLowerCase();
  if (!wanted) return null;
  const exact = folders.find((folder) => clean(folder).toLowerCase() === wanted);
  if (exact !== undefined) return clean(exact);
  const named = folders.filter(
    (folder) => (clean(folder).split('/').pop() ?? '').toLowerCase() === wanted,
  );
  return named.length === 1 ? clean(named[0]!) : null;
}

export interface IndexAskWorkspaceOptions {
  readonly index: WorkspaceIndex;
  readonly catalogId: string;
  readonly read: (path: string) => Promise<string | null>;
  /** Notes to leave out: saved chats. */
  readonly excluded?: () => ReadonlySet<string>;
  readonly tasks?: () => string | null;
  readonly semantic?: boolean;
}

/** {@link AskWorkspace} over a workspace index and a way to read a note. */
export function createIndexAskWorkspace(options: IndexAskWorkspaceOptions): AskWorkspace {
  const { index } = options;
  const excluded = () => options.excluded?.() ?? new Set<string>();
  const allowed = (path: string, without: ReadonlySet<string>) =>
    !without.has(path) && !without.has(`/${path}`);
  return {
    catalogId: options.catalogId,
    notes() {
      const without = excluded();
      return index
        .getDocuments()
        .filter((document) => document.format === 'markdown' && allowed(document.path, without))
        .map((document) => ({
          path: clean(document.path),
          title: document.title || stem(document.path),
          modified: document.lastModified,
          words: document.wordCount,
          ...(document.tags?.length ? { tags: document.tags } : {}),
        }));
    },
    folders: () => index.getDirectories().map(clean),
    read: (path) => options.read(`/${clean(path)}`),
    ...(options.semantic !== false && index.find && index.getStatus().ranked
      ? {
          async findByMeaning(query, limit) {
            const without = excluded();
            const hits = await index.find!(query, {
              limit,
              perDocument: 3,
              ...(without.size > 0 ? { exclude: without } : {}),
            });
            return hits
              .filter((hit) => hit.meaning && allowed(hit.path, without))
              .map((hit) => ({
                path: clean(hit.path),
                title: hit.title || stem(hit.path),
                headings: hit.headingPath,
                lineStart: hit.lineStart,
                lineEnd: hit.lineEnd,
                snippet: hit.snippet,
              }));
          },
        }
      : {}),
    async findByWords(query, limit) {
      const without = excluded();
      const result = await index.search({ text: query.slice(0, 256) });
      const hits: AskHit[] = [];
      for (const document of result.documents) {
        if (document.format !== 'markdown' || !allowed(document.path, without)) continue;
        for (const match of document.matches.slice(0, 3)) {
          if (hits.length >= limit) return hits;
          hits.push({
            path: clean(document.path),
            title: document.title || stem(document.path),
            headings: [],
            lineStart: match.line,
            lineEnd: match.line,
            snippet: match.snippet,
          });
        }
        if (document.matches.length === 0 && document.titleMatch && hits.length < limit) {
          hits.push({
            path: clean(document.path),
            title: document.title || stem(document.path),
            headings: [],
            lineStart: 1,
            lineEnd: 1,
            snippet: document.title,
          });
        }
      }
      return hits;
    },
    tasks: () => options.tasks?.() ?? null,
    async mentions(path) {
      const name = stem(clean(path));
      if (name.length < 3) return 0;
      const result = await index.search({ text: name });
      return result.documents.filter((document) => clean(document.path) !== clean(path)).length;
    },
  };
}
