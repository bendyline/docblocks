/**
 * Opening a folder as the active workspace, as one operation with an outcome.
 *
 * Opening crosses a picker, saving the folder to the workspace list, making a
 * storage provider, and leaving the document that is open now. Any step can
 * fail, the person can cancel the picker, and a newer navigation can overtake
 * the whole thing. The shell used to run these inline under one `catch` that
 * read every failure as a cancel, and returned early on a superseded request
 * holding a provider nobody released.
 *
 * Here each way it can end is an outcome the shell handles, and the operation
 * owns the provider it makes until it hands it over in `opened`: every other
 * outcome releases it. No React, so `test/open-folder.test.ts` covers each path.
 */

import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import { FsError } from '@bendyline/docblocks/filesystem';
import { noteSwallowed } from '@bendyline/docblocks/host';
import type { WorkspaceDescriptor } from '@bendyline/docblocks/workspace';

export interface PickedFolder {
  readonly descriptor: WorkspaceDescriptor;
  /** Present when picking already made the provider (the browser's folder picker does). */
  readonly provider?: FileSystemProvider;
}

export interface OpenFolderSteps {
  /** Ask the person for a folder. Null, or an AbortError, means they cancelled. */
  pick(): Promise<PickedFolder | null>;
  /** Add the folder to the saved workspace list. */
  saveDescriptor(descriptor: WorkspaceDescriptor): Promise<void>;
  /** Make the folder's provider when picking did not. */
  createProvider(descriptor: WorkspaceDescriptor): Promise<FileSystemProvider>;
  /** False once a newer navigation has started. */
  isCurrent(): boolean;
  /** Save and close the open document. False when it cannot be left now. */
  leaveCurrentDocument(): Promise<boolean>;
  /** Release a provider the shell never adopted. */
  release(provider: FileSystemProvider): Promise<void>;
}

export type OpenFolderStage = 'pick' | 'save' | 'open';

export type OpenFolderOutcome =
  | {
      readonly kind: 'opened';
      readonly descriptor: WorkspaceDescriptor;
      readonly provider: FileSystemProvider;
    }
  /** The person closed the picker. */
  | { readonly kind: 'cancelled' }
  /** A newer navigation took over; it decides what is shown. */
  | { readonly kind: 'superseded' }
  /** The open document could not be left (its own notice explains why). */
  | { readonly kind: 'stayed' }
  | { readonly kind: 'failed'; readonly stage: OpenFolderStage; readonly error: unknown };

export async function openFolder(steps: OpenFolderSteps): Promise<OpenFolderOutcome> {
  let picked: PickedFolder | null;
  try {
    picked = await steps.pick();
  } catch (error: unknown) {
    return isPickerCancel(error) ? { kind: 'cancelled' } : { kind: 'failed', stage: 'pick', error };
  }
  if (!picked) return { kind: 'cancelled' };

  let provider = picked.provider ?? null;
  const releaseUnadopted = async (): Promise<void> => {
    if (!provider) return;
    try {
      await steps.release(provider);
    } catch (error: unknown) {
      noteSwallowed('workspace.open.release', error);
    }
  };
  const end = async (outcome: Exclude<OpenFolderOutcome, { kind: 'opened' }>) => {
    await releaseUnadopted();
    return outcome;
  };

  if (!steps.isCurrent()) return end({ kind: 'superseded' });
  try {
    await steps.saveDescriptor(picked.descriptor);
  } catch (error: unknown) {
    return end({ kind: 'failed', stage: 'save', error });
  }
  if (!steps.isCurrent()) return end({ kind: 'superseded' });
  if (!provider) {
    try {
      provider = await steps.createProvider(picked.descriptor);
    } catch (error: unknown) {
      return end({ kind: 'failed', stage: 'open', error });
    }
  }
  if (!steps.isCurrent()) return end({ kind: 'superseded' });
  let left: boolean;
  try {
    left = await steps.leaveCurrentDocument();
  } catch (error: unknown) {
    return end({ kind: 'failed', stage: 'open', error });
  }
  if (!left) return end(steps.isCurrent() ? { kind: 'stayed' } : { kind: 'superseded' });
  return { kind: 'opened', descriptor: picked.descriptor, provider };
}

/** The host's own picker (desktop, phones): the provider is made after the folder is saved. */
export function pickHostFolder(
  pickFolder: () => Promise<{ id: string; name: string; rootPath: string } | null | undefined>,
): () => Promise<PickedFolder | null> {
  return async () => {
    const info = await pickFolder();
    if (!info) return null;
    return {
      descriptor: {
        id: info.id,
        name: info.name,
        type: 'host-native',
        rootPath: info.rootPath,
        lastOpened: new Date().toISOString(),
      },
    };
  };
}

/** The browser's folder picker: it hands back the provider for the folder it opened. */
export function pickBrowserFolder(
  openFolderProvider: () => Promise<FileSystemProvider>,
): () => Promise<PickedFolder | null> {
  return async () => {
    const provider = await openFolderProvider();
    return {
      descriptor: {
        id: provider.id,
        name: provider.label,
        type: 'native',
        lastOpened: new Date().toISOString(),
      },
      provider,
    };
  };
}

/** The browser's folder picker rejects with AbortError when the person closes it. */
function isPickerCancel(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/** Plain words for a folder that did not open. Never a raw storage message. */
export function openFolderFailureText(stage: OpenFolderStage, error: unknown): string {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : '';
  if (
    name === 'NotAllowedError' ||
    name === 'SecurityError' ||
    (error instanceof FsError && error.code === 'permission-denied')
  ) {
    return "DocBlocks wasn't allowed to open that folder.";
  }
  switch (stage) {
    case 'pick':
      return "The folder picker couldn't be opened. Try again.";
    case 'save':
      return "The folder couldn't be added to your workspaces. Try again.";
    case 'open':
      return "The folder couldn't be opened. Try again.";
  }
}
