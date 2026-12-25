/**
 * Opening a saved workspace's storage, and switching the shell to it.
 *
 * Which provider a workspace needs depends on its kind: a transient one
 * (a loose file or `.dbk` opened from the OS) carries its provider in the
 * transient registry; a host folder needs the host to register it first; a
 * browser folder needs the browser's permission, which may be lapsed; the rest
 * are IndexedDB. The shell used to spell that out four times (startup, links
 * and hashes, the workspace picker, pinned documents), each a little
 * differently, and two of them dropped a host's refusal without a word.
 *
 * `openWorkspaceProvider` decides it once and says how it ended, including
 * whether the caller owns the provider (a transient one is the registry's).
 * `switchWorkspace` is the picker's whole operation: it owns what it opened
 * until the shell adopts it, and releases it on every other outcome. Neither
 * imports React, so `test/workspace-providers.test.ts` covers each path.
 */

import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import type {
  NativeFolderRestore,
  NativeFolderUnavailable,
} from '@bendyline/docblocks/filesystem/native';
import { noteSwallowed } from '@bendyline/docblocks/host';
import type { WorkspaceDescriptor } from '@bendyline/docblocks/workspace';

/** How a workspace's storage opened, or why it did not. */
export type WorkspaceProviderOutcome =
  | {
      readonly kind: 'ready';
      readonly provider: FileSystemProvider;
      /** False for a transient workspace: its registry owns the provider. */
      readonly owned: boolean;
    }
  /** A browser folder whose permission lapsed, was refused, or that is gone. */
  | { readonly kind: 'folder-access'; readonly reason: NativeFolderUnavailable }
  /** The host would not open it (no folder recorded, or registration refused). */
  | { readonly kind: 'unavailable'; readonly error: unknown };

export interface WorkspaceProviderSources {
  /** The registry's provider for a transient workspace, if this is one. */
  transient(workspaceId: string): FileSystemProvider | null;
  /** Ask the host to trust the folder again (desktop and phones). */
  registerHostWorkspace(workspaceId: string): Promise<void>;
  createHostProvider(workspace: WorkspaceDescriptor, rootPath: string): Promise<FileSystemProvider>;
  /** Restore a browser folder; `silent` never asks for permission. */
  restoreBrowserFolder(workspaceId: string, silent: boolean): Promise<NativeFolderRestore>;
  createIndexedDbProvider(workspace: WorkspaceDescriptor): Promise<FileSystemProvider>;
}

export interface OpenWorkspaceProviderOptions {
  /** Without a click (startup, background), never ask for folder permission. */
  readonly silent?: boolean;
}

export async function openWorkspaceProvider(
  workspace: WorkspaceDescriptor,
  sources: WorkspaceProviderSources,
  options: OpenWorkspaceProviderOptions = {},
): Promise<WorkspaceProviderOutcome> {
  const transient = sources.transient(workspace.id);
  if (transient) return { kind: 'ready', provider: transient, owned: false };
  if (workspace.type === 'host-native') {
    if (!workspace.rootPath) {
      return { kind: 'unavailable', error: new Error('The workspace has no folder recorded.') };
    }
    try {
      await sources.registerHostWorkspace(workspace.id);
      return {
        kind: 'ready',
        provider: await sources.createHostProvider(workspace, workspace.rootPath),
        owned: true,
      };
    } catch (error: unknown) {
      return { kind: 'unavailable', error };
    }
  }
  if (workspace.type === 'native') {
    const restored = await sources.restoreBrowserFolder(workspace.id, options.silent === true);
    return restored.kind === 'ready'
      ? { kind: 'ready', provider: restored.provider, owned: true }
      : { kind: 'folder-access', reason: restored.kind };
  }
  return { kind: 'ready', provider: await sources.createIndexedDbProvider(workspace), owned: true };
}

export interface SwitchWorkspaceSteps {
  open(): Promise<WorkspaceProviderOutcome>;
  /** False once a newer navigation has started. */
  isCurrent(): boolean;
  /** Save and close the open document. False when it cannot be left now. */
  leaveCurrentDocument(): Promise<boolean>;
  /** Release a provider the shell never adopted. */
  release(provider: FileSystemProvider): Promise<void>;
}

export type SwitchWorkspaceOutcome =
  | { readonly kind: 'switched'; readonly provider: FileSystemProvider }
  | { readonly kind: 'superseded' }
  /** The open document could not be left (its own notice explains why). */
  | { readonly kind: 'stayed' }
  | Exclude<WorkspaceProviderOutcome, { kind: 'ready' }>;

export async function switchWorkspace(
  steps: SwitchWorkspaceSteps,
): Promise<SwitchWorkspaceOutcome> {
  let opened: WorkspaceProviderOutcome;
  try {
    opened = await steps.open();
  } catch (error: unknown) {
    return { kind: 'unavailable', error };
  }
  if (opened.kind !== 'ready') return opened;
  const { provider, owned } = opened;
  const end = async (outcome: SwitchWorkspaceOutcome): Promise<SwitchWorkspaceOutcome> => {
    if (owned) {
      try {
        await steps.release(provider);
      } catch (error: unknown) {
        noteSwallowed('workspace.switch.release', error);
      }
    }
    return outcome;
  };
  if (!steps.isCurrent()) return end({ kind: 'superseded' });
  let left: boolean;
  try {
    left = await steps.leaveCurrentDocument();
  } catch (error: unknown) {
    return end({ kind: 'unavailable', error });
  }
  if (!left) return end(steps.isCurrent() ? { kind: 'stayed' } : { kind: 'superseded' });
  return { kind: 'switched', provider };
}
