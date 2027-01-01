/**
 * Ask carries out what it suggests, and the changes a person accepts, through
 * the app's page actions, so a suggested task or note lands where a typed one
 * would. These build the two objects the Ask panel takes.
 */

import type { ChangeTarget } from '@bendyline/docblocks-engine/ai/ask-changes';
import type { AskActions } from '@bendyline/docblocks-engine/ai/ask-proposals';
import type { PageWrites } from '@bendyline/docblocks-engine/ai/page-writes';
import { workspaceCatalogId } from './workspace-grounding.js';

/** Suggestions after an answer, run through `pageActions`; `open` shows what one created. */
export function askActionsFor(pageActions: PageWrites, open: (path: string) => void): AskActions {
  return {
    run: async (action) =>
      (await import('@bendyline/docblocks-engine/ai/chat-actions')).applyProposedAction(
        action,
        pageActions,
      ),
    open,
  };
}

/**
 * Where accepted changes are written: only the workspace they were proposed
 * in. Undefined until there are page actions and an open workspace.
 */
export function askChangeTargetFor(
  pageActions: PageWrites | null | undefined,
  workspaceId: string | null | undefined,
): ChangeTarget | undefined {
  if (!pageActions || !workspaceId) return undefined;
  return { workspace: workspaceCatalogId(workspaceId), runner: pageActions };
}
