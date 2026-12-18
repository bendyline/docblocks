/**
 * The tools Ask gives the model for a turn, and what each one does.
 *
 * Reading tools look at the workspace: a note's Markdown, a search, a folder
 * listing, the task list. Writing tools never write. Each stages a change
 * (`ask-changes.ts`) that the person sees as a card and may accept, and tells
 * the model so, which keeps it from claiming a change that has not happened.
 *
 * Every note a tool shows is given a source number. The answer cites those
 * numbers, and the turn keeps the text behind each one, so a citation opens
 * the note at the lines that were read.
 *
 * Names avoid those of Gezel's built-in tools (`read_file`, `search`,
 * `create_task`, `list_tasks`…), which its loop reserves.
 */
import {
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  workspacePassageUri,
  type AiChatEvidence,
  type AiTurnTool,
  type AiTurnToolCallPayload,
  type AiTurnToolResult,
} from '@bendyline/docblocks/host';
import { normalizeDue } from '@bendyline/docblocks/properties';

import { applyNoteEdits, lineChanges, type ChangeStore, type NoteEdit } from './ask-changes.js';
import { readNote } from './ask-read.js';
import {
  clean,
  findFolder,
  findNote,
  type AskHit,
  type AskNote,
  type AskWorkspace,
} from './ask-workspace.js';

const SEARCH_HITS = 8;
/** One read of a note when no last line is asked for: about 300 lines of prose. */
const READ_PAGE_CHARACTERS = 24_000;
const LIST_ENTRIES = 60;
const NOTE_CHARACTERS = 200_000;
const TITLE_CHARACTERS = 160;
const JOURNAL_CHARACTERS = 500;
const TASK_NOTES_CHARACTERS = 4_000;
const SOURCE_TEXT_CHARACTERS = 4_000;

const text = { type: 'string' } as const;

const NEW_NOTE = {
  title: text,
  markdown: { ...text, description: "The note's content." },
} as const;

export const ASK_TOOLS: readonly AiTurnTool[] = [
  {
    name: 'read_note',
    description:
      "Read a note's Markdown with line numbers. Give its path, file name or title. A long note comes back in parts: read on with from_line.",
    parameters: {
      type: 'object',
      properties: {
        path: { ...text, description: 'Path, file name or title of the note.' },
        from_line: { type: 'integer', description: 'First line to read. Defaults to 1.' },
        to_line: { type: 'integer', description: 'Last line to read.' },
      },
      required: ['path'],
    },
    core: true,
  },
  {
    name: 'search_notes',
    description:
      'Search every note. Returns matching passages with their note and line numbers; read_note shows more around one.',
    parameters: {
      type: 'object',
      properties: {
        query: { ...text, description: 'What to look for.' },
        by: {
          type: 'string',
          enum: ['meaning', 'words'],
          description: 'meaning finds related passages; words finds exact words.',
        },
      },
      required: ['query'],
    },
    core: true,
  },
  {
    name: 'list_notes',
    description: 'List the notes and folders in the workspace, or in one folder.',
    parameters: {
      type: 'object',
      properties: { folder: { ...text, description: 'Folder to list. Omit for the top level.' } },
    },
  },
  {
    name: 'due_tasks',
    description:
      "The person's dated tasks from their Tasks folder: overdue, due in the next two weeks, and recently finished. A to-do list or checklist written in a note is not here; read that note.",
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'edit_note',
    description:
      'Propose changes to a note. Each edit replaces text you quote exactly from the note (without line numbers) with new text. The person reviews the change before anything is written.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...text, description: 'Path, file name or title of the note.' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              find: { ...text, description: 'Exact text in the note. It must appear once.' },
              replace: { ...text, description: 'Text to put in its place. Empty deletes it.' },
            },
            required: ['find', 'replace'],
          },
        },
      },
      required: ['path', 'edits'],
    },
    core: true,
  },
  {
    name: 'replace_note',
    description:
      'Propose a full rewrite of a note you have read, for reorganizing it. Give the complete new Markdown. The person reviews it before anything is written.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...text, description: 'Path, file name or title of the note.' },
        markdown: { ...text, description: 'The whole note as it should be.' },
      },
      required: ['path', 'markdown'],
    },
  },
  {
    name: 'create_note',
    description: 'Propose a new note. The person reviews it before it is created.',
    parameters: {
      type: 'object',
      properties: {
        ...NEW_NOTE,
        folder: { ...text, description: 'Folder to put it in. Omit for the Unfiled drawer.' },
      },
      required: ['title', 'markdown'],
    },
    core: true,
  },
  {
    name: 'move_note',
    description: 'Propose moving a note into another folder. The person confirms it.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...text, description: 'Path, file name or title of the note.' },
        to_folder: { ...text, description: 'An existing folder.' },
      },
      required: ['path', 'to_folder'],
    },
  },
  {
    name: 'add_task',
    description: "Propose a task for the person's task list. They confirm it.",
    parameters: {
      type: 'object',
      properties: {
        title: text,
        due: { ...text, description: 'YYYY-MM-DD, or YYYY-MM-DDTHH:mm.' },
        category: text,
        notes: { ...text, description: 'Details, as Markdown.' },
      },
      required: ['title'],
    },
    core: true,
  },
  {
    name: 'add_journal_entry',
    description: "Propose one line for today's journal. The person confirms it.",
    parameters: {
      type: 'object',
      properties: { text: { ...text, description: 'One line.' } },
      required: ['text'],
    },
  },
];

/** One thing the model did during a turn, for the activity the person sees. */
export type AskStep =
  | {
      readonly kind: 'read';
      readonly path: string;
      readonly title: string;
      readonly lineStart: number;
      readonly lineEnd: number;
      readonly totalLines: number;
    }
  | {
      readonly kind: 'search';
      readonly query: string;
      readonly by: 'meaning' | 'words';
      readonly hits: number;
    }
  | { readonly kind: 'list'; readonly folder: string | null; readonly count: number }
  | { readonly kind: 'tasks' }
  /** Read part of an article from a knowledge catalog (`read_reference`). */
  | {
      readonly kind: 'reference';
      readonly title: string;
      readonly catalog: string;
      readonly continued: boolean;
      readonly more: boolean;
    }
  /** Listed catalog articles on a subject (`search_references`). */
  | { readonly kind: 'references'; readonly query: string; readonly hits: number }
  | { readonly kind: 'staged'; readonly changeId: string }
  | { readonly kind: 'failed'; readonly tool: string; readonly message: string };

export interface AskSources {
  /** The source number for these lines of a note, new or already given. */
  add(source: {
    path: string;
    title: string;
    lineStart: number;
    lineEnd: number;
    text: string;
  }): number;
  /**
   * The source number for a passage from one of the person's knowledge
   * catalogs, new or already given. It keeps its catalog, so the person sees
   * where it came from. `characters` keeps more of it than a passage's usual
   * share, for a page of an article the model read whole.
   */
  reference(passage: AiChatEvidence, characters?: number): number;
  /** Everything shown to the model this turn, in source-number order. */
  evidence(): AiChatEvidence[];
}

export function createAskSources(catalogId: string): AskSources {
  const keys = new Map<string, number>();
  const evidence: AiChatEvidence[] = [];
  return {
    add(source) {
      const key = `${source.path}#${source.lineStart}-${source.lineEnd}`;
      const known = keys.get(key);
      if (known !== undefined) return known;
      const uri = workspacePassageUri(catalogId, source.path, source.lineStart, source.lineEnd);
      evidence.push({
        title: source.title,
        catalogId: WORKSPACE_KNOWLEDGE_CATALOG_ID,
        text: source.text.slice(0, SOURCE_TEXT_CHARACTERS),
        ...(uri ? { uri } : {}),
      });
      keys.set(key, evidence.length);
      return evidence.length;
    },
    reference(passage, characters = SOURCE_TEXT_CHARACTERS) {
      const key = `reference:${passage.catalogId}:${passage.uri ?? passage.title}:${passage.text.slice(0, 200)}`;
      const known = keys.get(key);
      if (known !== undefined) return known;
      evidence.push({
        title: passage.title,
        catalogId: passage.catalogId,
        text: passage.text.slice(0, Math.min(characters, READ_PAGE_CHARACTERS)),
        ...(passage.uri ? { uri: passage.uri } : {}),
      });
      keys.set(key, evidence.length);
      return evidence.length;
    },
    evidence: () => [...evidence],
  };
}

export interface AskToolContext {
  readonly scopeKey?: string;
  readonly current?: () => boolean;
  readonly workspace: AskWorkspace;
  readonly changes: ChangeStore;
  readonly turnId: number;
  readonly sources: AskSources;
  onStep(step: AskStep): void;
}

class ToolProblem extends Error {}

const string = (value: unknown): string => (typeof value === 'string' ? value : '');

function oneLine(value: unknown, maximum: number): string {
  return string(value).replace(/\s+/gu, ' ').trim().slice(0, maximum);
}

function fitted(result: string, budget: number): string {
  if (result.length <= budget) return result;
  const note = '\n[Cut to fit. Ask for less at a time.]';
  return result.slice(0, Math.max(0, budget - note.length)) + note;
}

const REVIEW =
  'Nothing is changed until the person accepts it, so do not say it is done: say what you proposed.';

function note(context: AskToolContext, reference: unknown): AskNote {
  const wanted = string(reference).trim();
  if (!wanted) throw new ToolProblem('Give the path, file name or title of a note.');
  const found = findNote(context.workspace.notes(), wanted);
  if (found.kind === 'found') return found.note;
  if (found.kind === 'several') {
    throw new ToolProblem(
      `Several notes match "${wanted}". Use one of these paths: ${found.notes
        .map((entry) => entry.path)
        .join('; ')}`,
    );
  }
  throw new ToolProblem(`No note matches "${wanted}". Use search_notes or list_notes to find it.`);
}

/** The note as it stands for this conversation: with any change already proposed to it. */
async function current(context: AskToolContext, entry: AskNote) {
  const staged = context.changes.proposedText(
    context.workspace.catalogId,
    entry.path,
    context.scopeKey,
  );
  const saved = await context.workspace.read(entry.path);
  if (context.current?.() === false)
    throw new ToolProblem('The workspace or model changed during this turn.');
  if (saved === null && staged === null) {
    throw new ToolProblem(`${entry.path} could not be read. It may have been moved or deleted.`);
  }
  const base = (saved ?? '').replace(/\r\n?/gu, '\n');
  return { base, text: staged ?? base, staged: staged !== null };
}

function hitLine(context: AskToolContext, hit: AskHit): string {
  const number = context.sources.add({
    path: hit.path,
    title: [hit.title, ...hit.headings.filter((heading) => heading !== hit.title)].join(' › '),
    lineStart: hit.lineStart,
    lineEnd: hit.lineEnd,
    text: hit.snippet,
  });
  const lines =
    hit.lineEnd > hit.lineStart ? `lines ${hit.lineStart}-${hit.lineEnd}` : `line ${hit.lineStart}`;
  const under = hit.headings.length > 0 ? `, under ${hit.headings.join(' › ')}` : '';
  return `[${number}] ${hit.path} (${lines}${under})\n    ${hit.snippet.replace(/\s+/gu, ' ').trim()}`;
}

type Handler = (
  args: Readonly<Record<string, unknown>>,
  call: AiTurnToolCallPayload,
  context: AskToolContext,
) => Promise<string>;

const HANDLERS: Readonly<Record<string, Handler>> = {
  async read_note(args, call, context) {
    const entry = note(context, args.path);
    const { text: source, staged } = await current(context, entry);
    // Unless the model names the lines it wants, a read is a page, not as much
    // as the window could hold: one long note must not crowd out the rest of
    // the conversation. The outline that comes back says where to read on.
    const room = call.budgetCharacters - 160;
    const read = readNote(entry.path, source, {
      ...(typeof args.from_line === 'number' ? { fromLine: args.from_line } : {}),
      ...(typeof args.to_line === 'number' ? { toLine: args.to_line } : {}),
      budgetCharacters:
        typeof args.to_line === 'number' ? room : Math.min(room, READ_PAGE_CHARACTERS),
    });
    context.onStep({
      kind: 'read',
      path: entry.path,
      title: entry.title,
      lineStart: read.lineStart,
      lineEnd: read.lineEnd,
      totalLines: read.totalLines,
    });
    if (read.totalLines === 0) return read.text;
    const number = context.sources.add({
      path: entry.path,
      title: entry.title,
      lineStart: read.lineStart,
      lineEnd: read.lineEnd,
      text: read.excerpt,
    });
    const pending = staged
      ? '\n[This includes the changes you proposed, which the person has not accepted yet.]'
      : '';
    return `[${number}] ${read.text}${pending}`;
  },

  async search_notes(args, call, context) {
    const query = oneLine(args.query, 256);
    if (!query) throw new ToolProblem('Give something to search for.');
    const { workspace } = context;
    let by: 'meaning' | 'words' =
      args.by === 'words' || !workspace.findByMeaning ? 'words' : 'meaning';
    let hits =
      by === 'meaning'
        ? await workspace.findByMeaning!(query, SEARCH_HITS)
        : await workspace.findByWords(query, SEARCH_HITS);
    // A search by meaning that finds nothing may still have the exact words.
    if (hits.length === 0 && by === 'meaning' && args.by !== 'meaning') {
      by = 'words';
      hits = await workspace.findByWords(query, SEARCH_HITS);
    }
    context.onStep({ kind: 'search', query, by, hits: hits.length });
    if (hits.length === 0) {
      return `No notes match "${query}". Try other words, or list_notes to see what there is.`;
    }
    const lines: string[] = [];
    let used = 0;
    for (const hit of hits) {
      const line = hitLine(context, hit);
      if (lines.length > 0 && used + line.length > call.budgetCharacters - 120) break;
      lines.push(line);
      used += line.length + 1;
    }
    return `${lines.join('\n')}\n[read_note shows a note in full, or more lines around a passage.]`;
  },

  async list_notes(args, _call, context) {
    const { workspace } = context;
    const wanted = string(args.folder).trim();
    const folder = wanted ? findFolder(workspace.folders(), wanted) : '';
    if (folder === null) {
      throw new ToolProblem(
        `There is no folder "${wanted}". Folders: ${workspace.folders().map(clean).slice(0, 40).join('; ') || 'none'}`,
      );
    }
    const prefix = folder ? `${folder}/` : '';
    const inside = workspace.notes().filter((entry) => entry.path.startsWith(prefix));
    const here = inside
      .filter((entry) => !entry.path.slice(prefix.length).includes('/'))
      .sort((a, b) => b.modified.localeCompare(a.modified));
    const below = new Map<string, number>();
    for (const entry of inside) {
      const rest = entry.path.slice(prefix.length);
      const cut = rest.indexOf('/');
      if (cut > 0) below.set(rest.slice(0, cut), (below.get(rest.slice(0, cut)) ?? 0) + 1);
    }
    context.onStep({ kind: 'list', folder: folder || null, count: inside.length });
    if (inside.length === 0)
      return folder ? `${folder} has no notes.` : 'The workspace has no notes.';
    const lines = [
      ...[...below].map(
        ([name, count]) => `${prefix}${name}/  (${count} ${count === 1 ? 'note' : 'notes'})`,
      ),
      ...here
        .slice(0, LIST_ENTRIES)
        .map((entry) => `${entry.path}  (changed ${entry.modified.slice(0, 10)})`),
    ];
    if (here.length > LIST_ENTRIES)
      lines.push(`…and ${here.length - LIST_ENTRIES} more notes here.`);
    return lines.join('\n');
  },

  async due_tasks(_args, _call, context) {
    context.onStep({ kind: 'tasks' });
    // A small model takes "my todo list" for this. Nothing here means nothing
    // about a list kept in a note, and saying so sends it to read the note.
    return `${
      context.workspace.tasks() ?? 'No tasks are overdue, due soon or recently finished.'
    }\n[These are tasks from the Tasks folder only. A to-do list or checklist kept in a note is not here: find the note with search_notes and read it with read_note.]`;
  },

  async edit_note(args, _call, context) {
    const entry = note(context, args.path);
    const edits: NoteEdit[] = (Array.isArray(args.edits) ? args.edits : [])
      .filter((edit): edit is Record<string, unknown> => typeof edit === 'object' && edit !== null)
      .map((edit) => ({ find: string(edit.find), replace: string(edit.replace) }));
    const { base, text: source } = await current(context, entry);
    const outcome = applyNoteEdits(source, edits);
    if (!outcome.ok) throw new ToolProblem(outcome.problem);
    if (outcome.text === source) throw new ToolProblem('Those edits change nothing in the note.');
    return stageEdit(context, entry, base, outcome.text);
  },

  async replace_note(args, _call, context) {
    const entry = note(context, args.path);
    const markdown = string(args.markdown).replace(/\r\n?/gu, '\n');
    if (!markdown.trim()) {
      throw new ToolProblem(
        'Give the whole new note as markdown. To empty a note, ask the person.',
      );
    }
    if (markdown.length > NOTE_CHARACTERS) throw new ToolProblem('That is too long for one note.');
    const { base, text: source } = await current(context, entry);
    const proposed = markdown.endsWith('\n') ? markdown : `${markdown}\n`;
    if (proposed === source) throw new ToolProblem('That is the note as it already is.');
    return stageEdit(context, entry, base, proposed);
  },

  async create_note(args, _call, context) {
    const title = oneLine(args.title, TITLE_CHARACTERS);
    const markdown = string(args.markdown).trim().slice(0, NOTE_CHARACTERS);
    if (!title || !markdown) throw new ToolProblem('A new note needs a title and markdown.');
    const wanted = string(args.folder).trim();
    const folder = wanted ? findFolder(context.workspace.folders(), wanted) : null;
    if (wanted && folder === null) {
      throw new ToolProblem(
        `There is no folder "${wanted}". Omit folder to use the Unfiled drawer, or choose from: ${context.workspace.folders().map(clean).slice(0, 40).join('; ') || 'none'}`,
      );
    }
    const change = context.changes.stage({
      kind: 'create-note',
      workspace: context.workspace.catalogId,
      turnId: context.turnId,
      title,
      folder,
      markdown,
    });
    context.onStep({ kind: 'staged', changeId: change.id });
    return `Proposed a new note "${title}" in ${folder ?? 'the Unfiled drawer'}. ${REVIEW}`;
  },

  async move_note(args, _call, context) {
    const entry = note(context, args.path);
    const wanted = string(args.to_folder).trim();
    const folder = wanted ? findFolder(context.workspace.folders(), wanted) : null;
    if (!folder) {
      throw new ToolProblem(
        `There is no folder "${wanted}". Folders: ${context.workspace.folders().map(clean).slice(0, 40).join('; ') || 'none'}`,
      );
    }
    if (entry.path.slice(0, entry.path.lastIndexOf('/')) === folder) {
      throw new ToolProblem(`${entry.path} is already in ${folder}.`);
    }
    const mentions = await context.workspace.mentions(entry.path).catch(() => 0);
    if (context.current?.() === false)
      throw new ToolProblem('The workspace or model changed during this turn.');
    const change = context.changes.stage({
      kind: 'move',
      workspace: context.workspace.catalogId,
      turnId: context.turnId,
      path: entry.path,
      title: entry.title,
      toFolder: folder,
      mentions,
    });
    context.onStep({ kind: 'staged', changeId: change.id });
    return `Proposed moving ${entry.path} to ${folder}. ${REVIEW}`;
  },

  async add_task(args, _call, context) {
    const title = oneLine(args.title, TITLE_CHARACTERS);
    if (!title) throw new ToolProblem('A task needs a title.');
    const due = args.due === undefined || args.due === '' ? null : normalizeDue(args.due);
    if (args.due !== undefined && args.due !== '' && !due) {
      throw new ToolProblem('Write due as YYYY-MM-DD, or YYYY-MM-DDTHH:mm, or leave it out.');
    }
    const category = oneLine(args.category, 64);
    const notes = string(args.notes).trim().slice(0, TASK_NOTES_CHARACTERS);
    const change = context.changes.stage({
      kind: 'task',
      workspace: context.workspace.catalogId,
      turnId: context.turnId,
      title,
      ...(due ? { due } : {}),
      ...(category ? { category } : {}),
      ...(notes ? { notes } : {}),
    });
    context.onStep({ kind: 'staged', changeId: change.id });
    return `Proposed the task "${title}"${due ? `, due ${String(due)}` : ''}. ${REVIEW}`;
  },

  async add_journal_entry(args, _call, context) {
    const line = oneLine(args.text, JOURNAL_CHARACTERS);
    if (!line) throw new ToolProblem('Give the line to add.');
    const change = context.changes.stage({
      kind: 'journal',
      workspace: context.workspace.catalogId,
      turnId: context.turnId,
      text: line,
    });
    context.onStep({ kind: 'staged', changeId: change.id });
    return `Proposed a line for today's journal. ${REVIEW}`;
  },
};

function stageEdit(
  context: AskToolContext,
  entry: AskNote,
  base: string,
  proposed: string,
): string {
  const change = context.changes.stageEdit({
    ...(context.scopeKey ? { scopeKey: context.scopeKey } : {}),
    workspace: context.workspace.catalogId,
    turnId: context.turnId,
    path: entry.path,
    title: entry.title,
    base,
    proposed,
  });
  context.onStep({ kind: 'staged', changeId: change.id });
  const { added, removed } = lineChanges(change.base, change.proposed);
  return `Proposed a change to ${entry.path}: ${added} ${added === 1 ? 'line' : 'lines'} added, ${removed} removed. ${REVIEW} read_note shows the note with your proposal applied.`;
}

/**
 * Runs the model's tool calls for one turn. A problem the model can fix (a
 * note it misnamed, text it misquoted) comes back as a failed result that
 * says how; nothing here throws for one.
 */
export function createAskToolRunner(
  context: AskToolContext,
): (call: AiTurnToolCallPayload) => Promise<AiTurnToolResult> {
  return async (call) => {
    const handler = HANDLERS[call.name];
    if (!handler) return { text: `There is no tool named ${call.name}.`, isError: true };
    try {
      return { text: fitted(await handler(call.arguments, call, context), call.budgetCharacters) };
    } catch (error: unknown) {
      const message =
        error instanceof ToolProblem ? error.message : 'The tool could not finish. Try again.';
      context.onStep({ kind: 'failed', tool: call.name, message });
      return { text: message, isError: true };
    }
  };
}
