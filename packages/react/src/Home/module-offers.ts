/** Which kind folders Home's Modules offer to add. */

import type { FolderKind } from '@bendyline/docblocks/folders';
import type { WorkspaceSummary } from './useHomeDigests.js';

const FOLDER_MODULES = ['tasks', 'journal', 'unfiled'] as const satisfies readonly FolderKind[];

export type FolderModule = (typeof FOLDER_MODULES)[number];

/**
 * The kind folders to offer: those no workspace on this device has, as far as
 * Home knows. A workspace whose digest has not been read yet counts as having
 * none.
 */
export function folderModulesToOffer(
  here: readonly FolderKind[],
  elsewhere: readonly Pick<WorkspaceSummary, 'digest'>[],
): FolderModule[] {
  const added = new Set<FolderKind>(here);
  for (const summary of elsewhere) {
    for (const folder of summary.digest?.folders ?? []) added.add(folder.kind);
  }
  return FOLDER_MODULES.filter((kind) => !added.has(kind));
}
