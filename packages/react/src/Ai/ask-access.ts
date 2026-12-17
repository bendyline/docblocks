import type { AiError, AiStatus, AiErrorCode } from '@bendyline/docblocks/host';

/**
 * What Ask works with: the open workspace, always. Every chat can search and
 * read it and propose changes, which the person accepts one by one; there is
 * no narrower choice, so a chat never loses sight of a note it made.
 */
export interface AskAccess {
  status: AiStatus | null;
  workspaceId: string | null;
  workspaceName: string;
  chatFolder: string | null;
  openSettings: () => void;
  newDocument?: () => void;
  /** Also called after retrieval and at tool boundaries, including while the panel is closed. */
  current: () => boolean;
}

/** For a failure nothing explains. */
export const ASK_FAILED =
  'AI couldn’t finish this request. Try again or choose another model in AI settings.';

/**
 * What to tell the person about a failed request. The host's own sentence
 * comes first: it is written for people, and it often knows more than the
 * code does (the computer is short of memory, the engine is still starting,
 * the model cannot work on notes, DocBlocks built a request it refused). Every
 * other AI feature shows it as it is. Ask words a code itself only where its
 * context changes the meaning, and for a host that sent no sentence.
 */
export function askProblem(error: Pick<AiError, 'code' | 'message'>): string {
  // The host's sentences for this are about a selection; in Ask, the chat is what grew.
  if (error.code === 'budget-exceeded')
    return 'This is more than the model can handle at once. Start a new chat or ask about a smaller section.';
  return error.message.trim() || problemFor(error.code);
}

function problemFor(code: AiErrorCode): string {
  switch (code) {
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
    case 'invalid-request':
      return 'DocBlocks couldn’t send this to the AI because of a problem in DocBlocks itself, not your model or settings. Use Report issue to let us know.';
    default:
      return ASK_FAILED;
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
  if (status.kind === 'error') return askProblem(status.error);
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
