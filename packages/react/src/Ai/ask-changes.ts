/**
 * The changes Ask has proposed in one conversation, waiting for the person.
 *
 * The model never writes. Its write tools stage a change here, and each
 * change is shown as a card: an edited note as one diff, however many edits
 * the model made to it; a new note, a task, a journal line or a move as a
 * card of its own. Only Accept writes, and an accepted edit is merged with
 * whatever the person typed in the meantime.
 *
 * Kept per conversation, not in a component, so cards survive the panel
 * remounting when a note opens.
 */
import { mergeText } from '@bendyline/docblocks/document';
import type { DraftRevision } from './ask-draft.js';
import type { DueValue } from '@bendyline/docblocks/properties';

import type { PageActions } from '../Home/page-actions.js';

export type ChangeState =
  | 'pending'
  | 'applying'
  | 'accepted'
  | 'discarded'
  /** The note changed where the proposal changes it; it must be proposed again. */
  | 'conflict'
  | 'failed';

interface ChangeBase {
  readonly id: string;
  /**
   * The workspace it was proposed in, as `AskWorkspace.catalogId` names it. A
   * conversation outlives a change of workspace, and a change is only ever
   * written to the workspace the model read.
   */
  readonly workspace: string;
  /** The turn that proposed it. */
  readonly turnId: number;
  readonly state: ChangeState;
  /** Where an accepted change landed, to open it. */
  readonly resultPath?: string | null;
  readonly versionKept?: boolean;
}

export interface EditChange extends ChangeBase {
  readonly scopeKey?: string;
  readonly kind: 'edit';
  readonly path: string;
  readonly title: string;
  /** The note as the model read it. */
  readonly base: string;
  readonly proposed: string;
}

export interface CreateNoteChange extends ChangeBase {
  readonly kind: 'create-note';
  readonly title: string;
  /** Null files it in the Unfiled drawer. */
  readonly folder: string | null;
  readonly markdown: string;
}

export interface MoveChange extends ChangeBase {
  readonly kind: 'move';
  readonly path: string;
  readonly title: string;
  readonly toFolder: string;
  /** Other notes that mention this one; their links are not rewritten. */
  readonly mentions: number;
}

export interface TaskChange extends ChangeBase {
  readonly kind: 'task';
  readonly title: string;
  readonly due?: DueValue;
  readonly category?: string;
  readonly notes?: string;
}

export interface JournalChange extends ChangeBase {
  readonly kind: 'journal';
  readonly text: string;
}

export type StagedChange = EditChange | CreateNoteChange | MoveChange | TaskChange | JournalChange;

export interface NoteEdit {
  readonly find: string;
  readonly replace: string;
}

export type EditOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly problem: string };

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    found.push(at);
  }
  return found;
}

/**
 * Where `find` sits in `text` when its lines are compared without their
 * indentation and trailing spaces, as `[start, end)`. Models often drop a
 * list's indentation or add a trailing space when they quote a line back.
 */
function looseMatches(text: string, find: string): Array<readonly [number, number]> {
  const wanted = find
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.trim());
  while (wanted.length > 0 && wanted[wanted.length - 1] === '') wanted.pop();
  while (wanted.length > 0 && wanted[0] === '') wanted.shift();
  if (wanted.length === 0) return [];
  const lines = text.split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const matches: Array<readonly [number, number]> = [];
  for (let first = 0; first + wanted.length <= lines.length; first += 1) {
    if (wanted.every((line, index) => lines[first + index]!.trim() === line)) {
      const last = first + wanted.length - 1;
      matches.push([starts[first]!, starts[last]! + lines[last]!.length]);
    }
  }
  return matches;
}

const quoted = (text: string) => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
};

/**
 * `text` with each edit applied in turn. An edit's `find` must name one place:
 * no match and several matches are both refused, with what to do about it,
 * because guessing which the model meant is how the wrong paragraph changes.
 */
export function applyNoteEdits(text: string, edits: readonly NoteEdit[]): EditOutcome {
  if (edits.length === 0) return { ok: false, problem: 'No edits were given.' };
  // A refused call changes nothing. A small model otherwise reports the other
  // edits in it as made, so say they were not.
  const rest =
    edits.length > 1
      ? ` None of the ${edits.length} edits was made: send them all again with this one fixed.`
      : '';
  let current = text.replace(/\r\n?/gu, '\n');
  for (const [index, edit] of edits.entries()) {
    const label = edits.length > 1 ? `Edit ${index + 1}: ` : '';
    const find = edit.find.replace(/\r\n?/gu, '\n');
    if (!find.trim()) {
      return {
        ok: false,
        problem: `${label}\`find\` is empty. Quote the exact text to change, or use replace_note to rewrite the whole note.${rest}`,
      };
    }
    const exact = occurrences(current, find);
    let range: readonly [number, number] | null = null;
    let count = exact.length;
    if (exact.length === 1) range = [exact[0]!, exact[0]! + find.length];
    else if (exact.length === 0) {
      const loose = looseMatches(current, find);
      count = loose.length;
      if (loose.length === 1) range = loose[0]!;
    }
    if (!range) {
      return {
        ok: false,
        problem:
          count === 0
            ? `${label}the note has no text matching "${quoted(find)}". Read the note again and copy the text exactly as it appears, without the line numbers.${rest}`
            : `${label}"${quoted(find)}" appears ${count} times. Include more of the surrounding text so it names one place.${rest}`,
      };
    }
    let [start, end] = range;
    const replacement = edit.replace.replace(/\r\n?/gu, '\n');
    if (!replacement) {
      // A model deletes a line by replacing it with nothing. When only
      // whitespace is left around the match, the whole lines go, line break
      // included, rather than staying behind as blanks.
      const lineStart = current.lastIndexOf('\n', start - 1) + 1;
      const lineEnd = current[end - 1] === '\n' ? end - 1 : current.indexOf('\n', end);
      if (
        lineEnd !== -1 &&
        !current.slice(lineStart, start).trim() &&
        !current.slice(end, lineEnd).trim()
      ) {
        [start, end] = [lineStart, lineEnd + 1];
      }
    }
    current = current.slice(0, start) + replacement + current.slice(end);
  }
  return { ok: true, text: current };
}

/** Lines `proposed` adds to and removes from `base`, for a card's summary. */
export function lineChanges(base: string, proposed: string): { added: number; removed: number } {
  const before = base.split('\n');
  const after = proposed.split('\n');
  const counts = new Map<string, number>();
  for (const line of before) counts.set(line, (counts.get(line) ?? 0) + 1);
  let kept = 0;
  for (const line of after) {
    const left = counts.get(line) ?? 0;
    if (left > 0) {
      counts.set(line, left - 1);
      kept += 1;
    }
  }
  return { added: after.length - kept, removed: before.length - kept };
}

export interface ChangeSnapshot {
  readonly changes: readonly StagedChange[];
}

export interface ChangeStore {
  getSnapshot(): ChangeSnapshot;
  subscribe(listener: () => void): () => void;
  /** The note as proposed so far, when an edit to it is waiting. */
  proposedText(workspace: string, path: string, scopeKey?: string): string | null;
  /**
   * Stage an edited note. Further edits to a note with a waiting change are
   * folded into that change, so a note has one card and one diff.
   */
  stageEdit(input: {
    scopeKey?: string;
    workspace: string;
    turnId: number;
    path: string;
    title: string;
    base: string;
    proposed: string;
  }): EditChange;
  stage(change: StagedChangeInput): StagedChange;
  /** Marks a change as being applied; null when it is not waiting any more. */
  claim(id: string): StagedChange | null;
  settle(
    id: string,
    change: Partial<Pick<ChangeBase, 'state' | 'resultPath' | 'versionKept'>>,
  ): void;
  discardTurn(turnId: number): void;
  revise(id: string, ...change: Parameters<DraftRevision>): void;
  /** Forget everything: a new conversation starts with nothing proposed. */
  reset(): void;
}

type Staged<T extends StagedChange> = Omit<T, 'id' | 'state' | 'resultPath' | 'versionKept'>;
export type StagedChangeInput =
  | Staged<CreateNoteChange>
  | Staged<MoveChange>
  | Staged<TaskChange>
  | Staged<JournalChange>;

export function createChangeStore(): ChangeStore {
  let snapshot: ChangeSnapshot = { changes: [] };
  let nextId = 1;
  const listeners = new Set<() => void>();
  const publish = (changes: readonly StagedChange[]) => {
    snapshot = { changes };
    for (const listener of listeners) listener();
  };
  const waitingEdit = (workspace: string, path: string, scopeKey?: string) =>
    snapshot.changes.find(
      (change): change is EditChange =>
        change.kind === 'edit' &&
        change.workspace === workspace &&
        change.path === path &&
        change.scopeKey === scopeKey &&
        change.state === 'pending',
    );
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    proposedText: (workspace, path, scopeKey) =>
      waitingEdit(workspace, path, scopeKey)?.proposed ?? null,
    stageEdit(input) {
      const waiting = waitingEdit(input.workspace, input.path, input.scopeKey);
      if (waiting) {
        // The base stays the note as first read: the card shows everything
        // proposed since, and the merge on Accept starts from there.
        const next: EditChange = { ...waiting, turnId: input.turnId, proposed: input.proposed };
        publish(snapshot.changes.map((change) => (change === waiting ? next : change)));
        return next;
      }
      const change: EditChange = { ...input, kind: 'edit', id: `c${nextId++}`, state: 'pending' };
      publish([...snapshot.changes, change]);
      return change;
    },
    stage(input) {
      const change = { ...input, id: `c${nextId++}`, state: 'pending' } as StagedChange;
      publish([...snapshot.changes, change]);
      return change;
    },
    claim(id) {
      // Checked and marked in one step, so two clicks cannot both apply it.
      const change = snapshot.changes.find((entry) => entry.id === id);
      if (!change || (change.state !== 'pending' && change.state !== 'failed')) return null;
      publish(
        snapshot.changes.map((entry) =>
          entry === change ? { ...entry, state: 'applying' } : entry,
        ),
      );
      return change;
    },
    settle(id, change) {
      publish(
        snapshot.changes.map((entry) =>
          entry.id === id ? ({ ...entry, ...change } as StagedChange) : entry,
        ),
      );
    },
    revise(id, text, field) {
      publish(
        snapshot.changes.map((c) => {
          if (c.id !== id || (c.state !== 'pending' && c.state !== 'failed')) return c;
          switch (c.kind) {
            case 'create-note':
              return field === 'title' ? { ...c, title: text } : { ...c, markdown: text };
            case 'edit':
              return { ...c, proposed: text };
            case 'task':
              return { ...c, [field ?? 'title']: text };
            case 'journal':
              return { ...c, text };
            case 'move':
              return c;
          }
        }),
      );
    },
    discardTurn(turnId) {
      publish(
        snapshot.changes.filter(
          (c) => c.turnId !== turnId || c.state === 'accepted' || c.state === 'applying',
        ),
      );
    },
    reset() {
      // IDs stay unique while an older asynchronous acceptance may still settle.
      publish([]);
    },
  };
}

export type ChangeRunner = Pick<
  PageActions,
  'editDocument' | 'saveNote' | 'fileTo' | 'addDescribedTask' | 'appendToJournal'
>;

/** Where accepted changes are written: one workspace, through its page actions. */
export interface ChangeTarget {
  /** The workspace `runner` writes to, as `AskWorkspace.catalogId` names it. */
  readonly workspace: string;
  readonly runner: ChangeRunner;
}

export type AcceptOutcome =
  | {
      readonly state: 'accepted';
      readonly resultPath: string | null;
      readonly versionKept?: boolean;
    }
  | { readonly state: 'conflict' | 'failed' };

/**
 * Carry out one accepted change. An edit keeps a version of the note first and
 * is merged with the note as it is now: typing elsewhere in it survives, and
 * typing over the same lines stops the edit instead of losing either side.
 * Creating never replaces anything. `failed` means the runner has already told
 * the person why.
 */
export async function acceptChange(
  change: StagedChange,
  runner: ChangeRunner,
): Promise<AcceptOutcome> {
  switch (change.kind) {
    case 'edit': {
      let conflict = false;
      const written = await runner.editDocument(
        change.path,
        (current) => {
          const now = current.replace(/\r\n?/gu, '\n');
          const merged = mergeText(change.base, now, change.proposed);
          if (!merged.clean) {
            conflict = true;
            return current;
          }
          return merged.merged;
        },
        `change “${change.title}”`,
      );
      if (conflict) return { state: 'conflict' };
      return written
        ? { state: 'accepted', resultPath: change.path, versionKept: written.versionKept }
        : { state: 'failed' };
    }
    case 'create-note': {
      const path = await runner.saveNote(
        change.markdown,
        change.title,
        undefined,
        change.folder ?? undefined,
      );
      return path ? { state: 'accepted', resultPath: path } : { state: 'failed' };
    }
    case 'move': {
      const path = await runner.fileTo(change.path, change.toFolder);
      return path ? { state: 'accepted', resultPath: path } : { state: 'failed' };
    }
    case 'task': {
      const path = await runner.addDescribedTask({
        title: change.title,
        ...(change.due ? { due: change.due } : {}),
        ...(change.category ? { category: change.category } : {}),
        ...(change.notes ? { notes: change.notes } : {}),
      });
      return path ? { state: 'accepted', resultPath: path } : { state: 'failed' };
    }
    case 'journal':
      return (await runner.appendToJournal(change.text))
        ? { state: 'accepted', resultPath: null }
        : { state: 'failed' };
  }
}

/**
 * Accept one staged change in `target`, recording how it went on its card. A
 * change proposed in another workspace is left waiting: the same path there
 * is a different note.
 */
export async function acceptStagedChange(
  store: ChangeStore,
  id: string,
  target: ChangeTarget,
): Promise<boolean> {
  const waiting = store.getSnapshot().changes.find((entry) => entry.id === id);
  if (!waiting || waiting.workspace !== target.workspace) return false;
  const change = store.claim(id);
  if (!change) return false;
  let outcome: AcceptOutcome;
  try {
    outcome = await acceptChange(change, target.runner);
  } catch {
    outcome = { state: 'failed' };
  }
  store.settle(id, outcome);
  return true;
}
