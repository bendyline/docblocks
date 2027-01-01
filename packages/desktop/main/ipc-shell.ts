/** IPC handlers for bounded shell operations over existing capabilities. */

import { shell } from 'electron';
import { parseOpenExternalUrl } from '@bendyline/docblocks/host';
import { SHELL_CHANNELS } from '@bendyline/docblocks/host/ipc';

import { handleTrustedChannel } from './ipc-authority.js';
import { getWorkspaceRoots } from './workspace-roots.js';

function registeredWorkspaceRoot(workspaceId: string): string {
  const workspace = getWorkspaceRoots().get(workspaceId);
  if (!workspace) throw new Error('Workspace capability is not registered');
  return workspace.rootPath;
}

export function registerShellIpc(): void {
  handleTrustedChannel(SHELL_CHANNELS.revealInFolder, async (_event, workspaceId, path) => {
    const roots = getWorkspaceRoots();
    const absolutePath = await roots.resolvePhysical(registeredWorkspaceRoot(workspaceId), path);
    shell.showItemInFolder(absolutePath);
  });

  handleTrustedChannel(SHELL_CHANNELS.openWorkspaceFolder, async (_event, workspaceId) => {
    const roots = getWorkspaceRoots();
    const absolutePath = await roots.resolvePhysical(registeredWorkspaceRoot(workspaceId), '');
    const errorMessage = await shell.openPath(absolutePath);
    if (errorMessage) throw new Error(errorMessage);
  });

  handleTrustedChannel(SHELL_CHANNELS.openExternal, async (_event, urlValue) => {
    const url = parseOpenExternalUrl(urlValue);
    if (!url) {
      throw new Error(
        'Only credential-free HTTP(S) URLs or support email may be opened externally',
      );
    }
    await shell.openExternal(url);
  });
}
