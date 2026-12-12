import type { AiStatus, AiErrorCode } from '@bendyline/docblocks/host';
import type { AskWorkspace } from './ask-workspace.js';

export type AskScope = 'chat' | 'note' | 'workspace';
export interface AskNoteSnapshot {
  path: string;
  catalogId: string;
  text: string;
}

export interface AskAccess {
  status: AiStatus | null;
  workspaceId: string | null;
  workspaceName: string;
  allowed: boolean;
  note: { path: string; snapshot: () => AskNoteSnapshot | null } | null;
  chatFolder: string | null;
  openSettings: () => void;
  newDocument?: () => void;
  /** Also called after retrieval and at tool boundaries, including while the panel is closed. */
  current: () => boolean;
}

export function askProblem(code: AiErrorCode): string {
  switch (code) {
    case 'budget-exceeded':
      return 'This is more than the model can handle at once. Start a new chat or ask about a smaller section.';
    case 'model-unavailable':
    case 'model-download-failed':
    case 'runtime-missing':
      return 'This model isn’t ready. Choose an available model in AI settings.';
    case 'approval-required':
    case 'approval-denied':
    case 'approval-timeout':
    case 'approval-expired':
    case 'inference-disabled':
      return 'AI needs permission. Check your connection in AI settings.';
    case 'provider-unavailable':
      return 'The AI provider stopped responding.';
    case 'timeout':
    case 'rate-limited':
      return 'AI is busy. Wait a moment and try again.';
    default:
      return 'AI couldn’t finish this request. Try again or choose another model in AI settings.';
  }
}

/** Readiness for chat alone. Neither a search index nor tool support is required. */
export function askBlocker(status: AiStatus | null): string | null {
  if (!status) return 'Checking AI…';
  if (status.kind === 'unavailable') {
    return status.reason === 'opt-out'
      ? 'AI is off. You can still write and save notes without it.'
      : 'AI is unavailable on this device. You can still write and save notes.';
  }
  if (status.kind === 'error') return askProblem(status.error.code);
  if (status.kind === 'connecting')
    return status.step === 'awaiting-approval'
      ? 'Finish connecting in AI settings.'
      : 'Getting AI ready…';
  if (!status.model) return 'Choose a model in AI settings to start asking questions.';
  switch (status.model.availability) {
    case 'downloading':
      return 'Your model is downloading. Check progress in AI settings.';
    case 'download-required':
      return 'This model needs a download. Review its size in AI settings.';
    case 'unavailable':
      return 'Choose an available model in AI settings.';
  }
  return null;
}

/** No index or storage handle. Even a guessed path can only resolve to this immutable snapshot. */
export function singleNoteWorkspace(note: AskNoteSnapshot): AskWorkspace {
  const { path, text, catalogId } = note;
  const title = path
    .split('/')
    .pop()!
    .replace(/\.[^.]+$/u, '');
  return {
    catalogId,
    notes: () => [{ path, title, modified: '', words: text.split(/\s+/u).length }],
    folders: () => [],
    read: async (wanted) => (wanted === path ? text : null),
    tasks: () => null,
    mentions: async () => 0,
    async findByWords(query, limit) {
      const needle = query.toLowerCase();
      const hits = [];
      for (const [i, line] of text.split('\n').entries()) {
        if (hits.length >= limit) break;
        if (line.toLowerCase().includes(needle))
          hits.push({
            path,
            title,
            headings: [],
            lineStart: i + 1,
            lineEnd: i + 1,
            snippet: line.slice(0, 500),
          });
      }
      return hits;
    },
  };
}
