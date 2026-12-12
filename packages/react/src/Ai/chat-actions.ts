/**
 * What Ask can offer to do after a plain chat answer: create tasks, notes and
 * journal lines. This is the path for a host or model that cannot run a turn
 * with tools; where it can, the model proposes its changes itself, edits to
 * existing notes included (`ask-tools.ts`, `ask-changes.ts`).
 *
 * The model proposes; nothing happens until the person confirms. Proposals
 * come back as structured output (a JSON value matching a schema), which
 * every DocBlocks host can carry. Each proposal is checked here before it is
 * shown: unknown kinds and anything malformed are dropped. Nothing here
 * changes an existing document.
 */

import type { AiChatRequest, AiResponseFormat } from '@bendyline/docblocks/host';
import { normalizeDue } from '@bendyline/docblocks/properties';
import type { PageActions } from '../Home/page-actions.js';

export const ACTION_LIMITS = {
  maxActions: 12,
  maxTitle: 160,
  maxText: 4_000,
} as const;

export type ProposedAction =
  | {
      readonly kind: 'create-task';
      readonly title: string;
      readonly due?: string;
      readonly category?: string;
      readonly notes?: string;
    }
  | { readonly kind: 'create-note'; readonly title: string; readonly markdown: string }
  | { readonly kind: 'add-journal-entry'; readonly text: string };

const ACTION_KINDS = ['create_task', 'create_note', 'add_journal_entry'] as const;

/**
 * One flat object per action, optional fields by kind: grammar-constrained
 * engines handle this more reliably than a union of shapes.
 */
export const ACTIONS_RESPONSE_FORMAT: AiResponseFormat = {
  type: 'json_schema',
  name: 'docblocks_actions',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['actions'],
    properties: {
      actions: {
        type: 'array',
        maxItems: ACTION_LIMITS.maxActions,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['type'],
          properties: {
            type: { type: 'string', enum: [...ACTION_KINDS] },
            title: { type: 'string' },
            due: { type: 'string', description: 'YYYY-MM-DD, or YYYY-MM-DDTHH:mm' },
            category: { type: 'string' },
            text: { type: 'string' },
            markdown: { type: 'string' },
          },
        },
      },
    },
  },
};

export const ACTIONS_SYSTEM_PROMPT =
  "You turn an answer about the person's notes into actions they can confirm. Propose only what " +
  'the conversation clearly calls for, and nothing at all when it calls for nothing. Kinds: ' +
  'create_task (title, optional due as YYYY-MM-DD and category), create_note (title and markdown), ' +
  'add_journal_entry (text, one line). Use the dates in the task facts to resolve words such as ' +
  '"tomorrow". Never invent details the conversation does not contain.';

export function actionsRequest(input: {
  readonly question: string;
  readonly answer: string;
  readonly facts: string | null;
}): AiChatRequest {
  const parts = [
    `Question: ${input.question}`,
    `Answer: ${input.answer}`,
    ...(input.facts ? [`Task facts:\n${input.facts}`] : []),
    'Reply with the actions as JSON.',
  ];
  return {
    messages: [
      { role: 'system', content: ACTIONS_SYSTEM_PROMPT },
      { role: 'user', content: parts.join('\n\n') },
    ],
    purpose: 'chat',
    responseFormat: ACTIONS_RESPONSE_FORMAT,
    // Everything the model needs is in the prompt; more passages would only distract.
    searchKnowledge: false,
    temperature: 0,
  };
}

function text(value: unknown, maximum: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, maximum) : null;
}

function block(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, ACTION_LIMITS.maxText) : null;
}

/** The JSON object in a reply, tolerating a fenced block or prose around it. */
function jsonOf(reply: string): unknown {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** The actions a reply proposes that can be offered, in order. */
export function parseProposedActions(reply: string): ProposedAction[] {
  const value = jsonOf(reply);
  if (typeof value !== 'object' || value === null) return [];
  const actions = (value as { actions?: unknown }).actions;
  if (!Array.isArray(actions)) return [];
  const proposed: ProposedAction[] = [];
  const seen = new Set<string>();
  for (const raw of actions) {
    if (proposed.length >= ACTION_LIMITS.maxActions) break;
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    let action: ProposedAction | null = null;
    switch (entry.type) {
      case 'create_task': {
        const title = text(entry.title, ACTION_LIMITS.maxTitle);
        if (!title) break;
        const due = entry.due === undefined ? null : normalizeDue(entry.due);
        const category = text(entry.category, 64);
        const notes = block(entry.text ?? entry.markdown);
        action = {
          kind: 'create-task',
          title,
          ...(due ? { due } : {}),
          ...(category ? { category } : {}),
          ...(notes ? { notes } : {}),
        };
        break;
      }
      case 'create_note': {
        const title = text(entry.title, ACTION_LIMITS.maxTitle);
        const markdown = block(entry.markdown ?? entry.text);
        if (title && markdown) action = { kind: 'create-note', title, markdown };
        break;
      }
      case 'add_journal_entry': {
        const line = text(entry.text, 500);
        if (line) action = { kind: 'add-journal-entry', text: line };
        break;
      }
    }
    if (!action) continue;
    const key = JSON.stringify(action);
    if (seen.has(key)) continue;
    seen.add(key);
    proposed.push(action);
  }
  return proposed;
}

/** One line saying what an action will do, for the confirmation card. */
export function describeAction(action: ProposedAction): string {
  switch (action.kind) {
    case 'create-task':
      return `New task “${action.title}”${action.due ? `, due ${action.due}` : ''}${
        action.category ? ` (${action.category})` : ''
      }`;
    case 'create-note':
      return `New note “${action.title}” in Unfiled`;
    case 'add-journal-entry':
      return `Add to today’s journal: “${action.text}”`;
  }
}

export type ProposalRunner = Pick<PageActions, 'addDescribedTask' | 'saveNote' | 'appendToJournal'>;

/** An action that was carried out, and the document it created when there is one to open. */
export interface AppliedAction {
  readonly path: string | null;
}

const at = (path: string | null): AppliedAction | null => (path ? { path } : null);

/**
 * Carry out one confirmed action. Creating never replaces anything: a taken
 * name gets a number. Null when it did not happen (the runner has already
 * said why).
 */
export async function applyProposedAction(
  action: ProposedAction,
  runner: ProposalRunner,
): Promise<AppliedAction | null> {
  switch (action.kind) {
    case 'create-task':
      return at(
        await runner.addDescribedTask({
          title: action.title,
          ...(action.due ? { due: action.due } : {}),
          ...(action.category ? { category: action.category } : {}),
          ...(action.notes ? { notes: action.notes } : {}),
        }),
      );
    case 'create-note':
      return at(await runner.saveNote(action.markdown, action.title));
    case 'add-journal-entry':
      return (await runner.appendToJournal(action.text)) ? { path: null } : null;
  }
}
