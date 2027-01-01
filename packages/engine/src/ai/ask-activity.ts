/**
 * The words for what the model did during an Ask turn: each note it read and
 * each search it ran, as a person would say it.
 */
import type { AskStep } from './ask-tools.js';

const TOOL_WORDS: Readonly<Record<string, string>> = {
  read_note: 'read a note',
  search_notes: 'search your notes',
  list_notes: 'list your notes',
  due_tasks: 'check your tasks',
  edit_note: 'change a note',
  replace_note: 'rewrite a note',
  create_note: 'write a new note',
  move_note: 'move a note',
  add_task: 'add a task',
  add_journal_entry: 'add to your journal',
  read_reference: 'read a reference article',
  search_references: 'search your knowledge catalogs',
};

/** One step in words a person reads: what was looked at, never how. */
export function stepLabel(step: AskStep): string {
  switch (step.kind) {
    case 'read': {
      const part =
        step.totalLines > 0 && (step.lineStart > 1 || step.lineEnd < step.totalLines)
          ? `, lines ${step.lineStart}–${step.lineEnd} of ${step.totalLines}`
          : '';
      return `Read ${step.title}${part}`;
    }
    case 'search':
      return `Searched your notes for “${step.query}” (${
        step.hits === 0 ? 'nothing found' : `${step.hits} found`
      })`;
    case 'list':
      return step.folder ? `Looked in ${step.folder}` : 'Looked through your folders';
    case 'tasks':
      return 'Checked your tasks';
    case 'reference':
      return `Read ${step.title} in ${step.catalog}${step.continued ? ', further on' : ''}`;
    case 'references':
      return `Searched your catalogs for “${step.query}” (${
        step.hits === 0 ? 'nothing found' : `${step.hits} found`
      })`;
    case 'staged':
      return 'Proposed a change';
    case 'failed':
      return `Could not ${TOOL_WORDS[step.tool] ?? 'finish a step'}`;
  }
}

/** A turn's steps in one line, for when the answer has landed. */
export function stepsSummary(steps: readonly AskStep[]): string {
  const notes = new Set(steps.flatMap((step) => (step.kind === 'read' ? [step.path] : [])));
  const searches = steps.filter(
    (step) => step.kind === 'search' || step.kind === 'references',
  ).length;
  const articles = new Set(
    steps.flatMap((step) => (step.kind === 'reference' ? [step.title] : [])),
  );
  const parts = [
    ...(notes.size > 0 ? [`read ${notes.size} ${notes.size === 1 ? 'note' : 'notes'}`] : []),
    ...(articles.size > 0
      ? [`read ${articles.size} ${articles.size === 1 ? 'article' : 'articles'}`]
      : []),
    ...(searches > 0 ? [`searched ${searches === 1 ? 'once' : `${searches} times`}`] : []),
  ];
  if (parts.length === 0) return `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
