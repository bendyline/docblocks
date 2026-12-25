/** IPC handler for bounded native clipboard writes. */

import { clipboard } from 'electron';
import { CLIPBOARD_CHANNELS } from '@bendyline/docblocks/host/ipc';

import { handleTrustedChannel } from './ipc-authority.js';
import { getWorkspaceRoots } from './workspace-roots.js';

export function registerClipboardIpc(): void {
  handleTrustedChannel(CLIPBOARD_CHANNELS.writeText, (_event, text) => {
    clipboard.writeText(text);
  });

  handleTrustedChannel(
    CLIPBOARD_CHANNELS.writeWorkspacePath,
    async (_event, workspaceId, workspacePath) => {
      const roots = getWorkspaceRoots();
      const workspace = roots.get(workspaceId);
      if (!workspace) throw new Error('Workspace capability is not registered');
      const absolutePath = await roots.resolvePhysical(workspace.rootPath, workspacePath);
      clipboard.writeText(absolutePath);
    },
  );
}
