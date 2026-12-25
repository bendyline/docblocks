/**
 * What the shell tries to open at launch, in order, decided without side effects.
 *
 * A launch can arrive with a shared-document link, a page route (Home, Tasks,
 * a folder's page), or a document route in the URL hash; it may be set to
 * open on Home; and the last session left a document behind. Each is tried in
 * that order until one opens; after them the shell falls back to the most
 * recently used workspace and finally a new default one. Workspace ids are
 * remapped through the host's reconciliation first, so an id an upgrade
 * replaced never reopens a different folder.
 *
 * `planStartup` is that order, as data. The shell's startup effect runs the
 * attempts (`DocBlocksShell.tsx`, "Initialise workspace on mount"), and
 * `test/startup-plan.test.ts` holds the rules.
 */

import { parseSharedDocumentHash, type SharedDocumentPayload } from '@bendyline/docblocks/share';
import type { EditorView } from '@bendyline/squisq-editor-react';
import { parseShellPageHash, type ShellRoute } from '../Home/shell-routes.js';
import type { LaunchView } from '../preferences/launch-view.js';
import type { LastState } from './last-state.js';

/** Encode workspace + optional file path into a URL hash. */
export function buildDocumentHash(workspaceId: string, filePath?: string | null): string {
  const ws = encodeURIComponent(workspaceId);
  if (!filePath) return `#${ws}`;
  const fp = filePath.replace(/^\//, '');
  return `#${ws}/${encodeURIComponent(fp)}`;
}

/** Decode a URL hash into workspace id + file path; null for none or a malformed one. */
export function parseDocumentHash(
  hash: string,
): { workspaceId: string; filePath: string | null } | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  try {
    const slashIdx = raw.indexOf('/');
    if (slashIdx === -1) {
      return { workspaceId: decodeURIComponent(raw), filePath: null };
    }
    return {
      workspaceId: decodeURIComponent(raw.slice(0, slashIdx)),
      filePath: '/' + decodeURIComponent(raw.slice(slashIdx + 1)),
    };
  } catch {
    return null;
  }
}

export type StartupAttempt =
  /** A shared link that does not parse: say so, and open nothing else from it. */
  | { readonly kind: 'shared-invalid'; readonly message: string }
  /** A shared link: open it, whether or not it succeeds nothing else is tried. */
  | { readonly kind: 'shared'; readonly payload: SharedDocumentPayload }
  /** A page of the shell: open its workspace, then show the page. */
  | { readonly kind: 'page'; readonly workspaceId: string; readonly route: ShellRoute }
  /**
   * A document route. `replaceHash` is set when the workspace id was
   * remapped, so the address bar names the id that now holds the folder.
   */
  | {
      readonly kind: 'document';
      readonly workspaceId: string;
      readonly filePath: string | null;
      readonly replaceHash: string | null;
    }
  /** Open on Home: the last session's workspace, showing Home. */
  | { readonly kind: 'home'; readonly workspaceId: string }
  /** The last session's document. `remappedState` is saved back when the id changed. */
  | {
      readonly kind: 'last-document';
      readonly workspaceId: string;
      readonly filePath: string;
      readonly view: EditorView;
      readonly remappedState: LastState | null;
    };

export interface StartupInputs {
  readonly hash: string;
  /** Old workspace id → the id that now holds the same folder. */
  readonly idRemap: Readonly<Record<string, string>>;
  readonly launchView: LaunchView;
  readonly lastState: LastState | null;
}

/** The attempts, in the order the shell makes them. */
export function planStartup(inputs: StartupInputs): StartupAttempt[] {
  const remap = (id: string) => inputs.idRemap[id] ?? id;

  // Shared links are a distinct, bounded wire format. Never let malformed
  // shared input fall through and become a workspace id.
  const shared = parseSharedDocumentHash(inputs.hash);
  if (shared.kind === 'invalid') return [{ kind: 'shared-invalid', message: shared.message }];
  if (shared.kind === 'valid') return [{ kind: 'shared', payload: shared.payload }];

  const attempts: StartupAttempt[] = [];
  const page = parseShellPageHash(inputs.hash);
  if (page)
    attempts.push({ kind: 'page', workspaceId: remap(page.workspaceId), route: page.route });

  const documentRoute = parseDocumentHash(inputs.hash);
  if (documentRoute) {
    const workspaceId = remap(documentRoute.workspaceId);
    attempts.push({
      kind: 'document',
      workspaceId,
      filePath: documentRoute.filePath,
      replaceHash:
        workspaceId === documentRoute.workspaceId
          ? null
          : buildDocumentHash(workspaceId, documentRoute.filePath),
    });
  }

  // A first run has no last session and still sees the welcome screen.
  if (inputs.launchView === 'home' && inputs.lastState) {
    attempts.push({ kind: 'home', workspaceId: remap(inputs.lastState.workspaceId) });
  }

  if (inputs.lastState) {
    const workspaceId = remap(inputs.lastState.workspaceId);
    attempts.push({
      kind: 'last-document',
      workspaceId,
      filePath: inputs.lastState.filePath,
      view: inputs.lastState.view,
      remappedState:
        workspaceId === inputs.lastState.workspaceId ? null : { ...inputs.lastState, workspaceId },
    });
  }
  return attempts;
}
