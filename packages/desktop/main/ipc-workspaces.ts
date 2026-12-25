/**
 * IPC handlers for workspace management — default folder, picker, register.
 */

import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ElectronWorkspaceInfo } from '@bendyline/docblocks/host';
import { HOST_WIRE_LIMITS, isBoundedString } from '@bendyline/docblocks/host';

import { getWorkspaceRoots } from './workspace-roots.js';
import { updateSettings, readSettings } from './settings.js';
import { isSandboxed } from './security-scoped.js';
import {
  isMacOSDocumentsICloudManaged,
  suggestedDefaultRoot,
  iCloudAlternativeRoot,
} from './icloud-detect.js';
import { handleTrustedChannel } from './ipc-authority.js';
import { allocateWorkspaceId, deriveWorkspaceId } from './workspace-id.js';
import { developmentWorkspacePath, isDevelopmentRuntime } from './development-runtime.js';
import { ensurePersistedDefaultWorkspace, sameWorkspacePath } from './default-workspace.js';
import { missingWorkspaceIds } from './workspace-presence.js';
import { WORKSPACES_CHANNELS } from '@bendyline/docblocks/host/ipc';

async function ensureFolder(absPath: string): Promise<void> {
  await fs.mkdir(absPath, { recursive: true });
}

/**
 * Trust + persist a folder as a workspace root: register it in the fs
 * whitelist and upsert it into settings so it survives relaunch. Shared by
 * the folder picker and the git clone flow.
 */
export async function registerAndPersistWorkspace(
  rootPath: string,
  bookmark?: string,
): Promise<ElectronWorkspaceInfo> {
  const physicalRoot = await fs.realpath(path.resolve(rootPath));
  if (!(await fs.stat(physicalRoot)).isDirectory()) throw new Error('Workspace is not a directory');
  const settings = await readSettings();
  const existingByPath = settings.workspaces.find((workspace) =>
    sameWorkspacePath(workspace.rootPath, physicalRoot),
  );
  const id = existingByPath?.id ?? allocateWorkspaceId(physicalRoot, settings.workspaces);
  const name = existingByPath?.name ?? (path.basename(physicalRoot) || 'Folder');
  getWorkspaceRoots().register(id, physicalRoot);

  await updateSettings((s) => {
    const existing = s.workspaces.find((w) => w.id === id);
    if (existing) {
      // Refresh the bookmark — they can go stale, and re-picking renews it.
      if (bookmark) existing.bookmark = bookmark;
    } else {
      s.workspaces.push({ id, name, rootPath: physicalRoot, ...(bookmark ? { bookmark } : {}) });
    }
    return s;
  });

  return { id, name, rootPath: physicalRoot };
}

/** Ensure the source checkout's deterministic, production-isolated workspace. */
export async function ensureDevelopmentWorkspace(): Promise<ElectronWorkspaceInfo> {
  const rootPath = developmentWorkspacePath(app.getPath('documents'));
  await ensureFolder(rootPath);
  const info = await registerAndPersistWorkspace(rootPath);
  await updateSettings((settings) => ({
    ...settings,
    defaultWorkspaceRoot: info.rootPath,
  }));
  return info;
}

export function registerWorkspaceIpc(): void {
  const roots = getWorkspaceRoots();

  handleTrustedChannel(WORKSPACES_CHANNELS.list, async (): Promise<ElectronWorkspaceInfo[]> => {
    const settings = await readSettings();
    if (settings.workspaces.length > HOST_WIRE_LIMITS.arrayEntries) {
      throw new Error('Persisted workspace list exceeds the host entry limit');
    }
    return settings.workspaces.map(({ id, name, rootPath }) => {
      if (
        !isBoundedString(id, HOST_WIRE_LIMITS.identifierCharacters, 1) ||
        !isBoundedString(name, HOST_WIRE_LIMITS.labelCharacters, 1) ||
        !isBoundedString(rootPath, HOST_WIRE_LIMITS.pathCharacters, 1) ||
        !path.isAbsolute(rootPath)
      ) {
        throw new Error('Persisted workspace descriptor is invalid');
      }
      // The renderer seeds its starter document only into the app's own
      // default folder, never into a folder the user picked.
      return rootPath === settings.defaultWorkspaceRoot
        ? { id, name, rootPath, isDefault: true }
        : { id, name, rootPath };
    });
  });

  handleTrustedChannel(WORKSPACES_CHANNELS.listMissing, async (): Promise<string[]> => {
    const settings = await readSettings();
    if (settings.workspaces.length > HOST_WIRE_LIMITS.arrayEntries) {
      throw new Error('Persisted workspace list exceeds the host entry limit');
    }
    return missingWorkspaceIds(settings.workspaces);
  });

  handleTrustedChannel(
    WORKSPACES_CHANNELS.getDefault,
    async (event): Promise<ElectronWorkspaceInfo> => {
      const settings = await readSettings();

      // E2E override — tests pass an isolated workspace dir so they don't
      // touch DocBlocks inside the real OS Documents folder. Wins over saved defaults.
      const e2eRoot = process.env.DOCBLOCKS_E2E_DEFAULT_ROOT;
      if (e2eRoot) {
        await ensureFolder(e2eRoot);
        const physicalRoot = await fs.realpath(e2eRoot);
        const id = deriveWorkspaceId(physicalRoot);
        roots.register(id, physicalRoot);
        return { id, name: path.basename(physicalRoot) || 'DocBlocks', rootPath: physicalRoot };
      }

      // Source builds always use their dedicated development folder. This
      // branch precedes saved defaults so a developer's production workspace
      // can never become the implicit development target.
      if (isDevelopmentRuntime(app.isPackaged, process.env.NODE_ENV)) {
        return ensureDevelopmentWorkspace();
      }

      // Honour a previously configured default.
      if (settings.defaultWorkspaceRoot) {
        const rootPath = settings.defaultWorkspaceRoot;
        await ensureFolder(rootPath);
        return registerAndPersistWorkspace(rootPath);
      }

      // Ask the operating system for its Documents known folder instead of
      // constructing ~/Documents. This honors redirected locations such as
      // OneDrive Documents on Windows.
      const documentsPath = app.getPath('documents');

      // Mac App Store sandbox: the app can only freely write inside its own
      // container. `app.getPath('documents')` is redirected there by the sandbox,
      // so it's the one default that needs no user grant. Other folders are
      // reached via the picker, which mints a security-scoped bookmark. (The
      // iCloud nudge below is irrelevant inside the container.)
      if (isSandboxed()) {
        const root = suggestedDefaultRoot(documentsPath);
        await ensureFolder(root);
        const info = await registerAndPersistWorkspace(root);
        await updateSettings((s) => {
          return { ...s, defaultWorkspaceRoot: info.rootPath };
        });
        return info;
      }

      // First launch — consider iCloud on macOS and give the user one prompt.
      let chosenRoot = suggestedDefaultRoot(documentsPath);
      if (
        process.platform === 'darwin' &&
        isMacOSDocumentsICloudManaged(documentsPath) &&
        !settings.iCloudPromptShown
      ) {
        const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
        const answer = await dialog.showMessageBox(win!, {
          type: 'question',
          buttons: ['Use ~/Documents/DocBlocks', 'Use ~/DocBlocks (local only)', 'Cancel'],
          defaultId: 0,
          cancelId: 2,
          title: 'iCloud-synced Documents detected',
          message: 'Your ~/Documents folder is synced to iCloud Drive.',
          detail:
            'DocBlocks stores files on your computer. If you use ~/Documents/DocBlocks, your files will also sync to iCloud — which can cause sync delays and conflicts. Using ~/DocBlocks keeps files local to this Mac.',
        });
        if (answer.response === 1) chosenRoot = iCloudAlternativeRoot();
        if (answer.response === 2) throw new Error('Setup cancelled');
        await updateSettings((s) => ({ ...s, iCloudPromptShown: true }));
      }

      await ensureFolder(chosenRoot);
      const info = await registerAndPersistWorkspace(chosenRoot);

      await updateSettings((s) => {
        return { ...s, defaultWorkspaceRoot: info.rootPath };
      });

      return info;
    },
  );

  handleTrustedChannel(
    WORKSPACES_CHANNELS.pickFolder,
    async (event): Promise<ElectronWorkspaceInfo | null> => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const result = await dialog.showOpenDialog(win!, {
        title: 'Open folder',
        properties: ['openDirectory', 'createDirectory'],
        // MAS only: mint a security-scoped bookmark so we can regain access to
        // this folder after a relaunch. Empty/undefined in non-sandboxed builds.
        securityScopedBookmarks: isSandboxed(),
      });
      if (result.canceled || result.filePaths.length === 0) return null;

      const rootPath = result.filePaths[0];
      // The dialog already grants access for this session; the bookmark is what
      // restores it next launch (consumed in main.ts on startup).
      return registerAndPersistWorkspace(rootPath, result.bookmarks?.[0]);
    },
  );

  handleTrustedChannel(WORKSPACES_CHANNELS.register, async (_event, workspaceId: unknown) => {
    if (!isBoundedString(workspaceId, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
      throw new Error('Invalid workspace capability');
    }
    const settings = await readSettings();
    const persisted = settings.workspaces.find((workspace) => workspace.id === workspaceId);
    if (!persisted) {
      throw new Error(
        'Workspace root is not trusted. Open the folder with the native picker first.',
      );
    }

    await ensurePersistedDefaultWorkspace(persisted.rootPath, settings.defaultWorkspaceRoot);
    roots.register(persisted.id, persisted.rootPath);
  });

  handleTrustedChannel(WORKSPACES_CHANNELS.unregister, async (_event, id: unknown) => {
    if (!isBoundedString(id, HOST_WIRE_LIMITS.identifierCharacters, 1)) {
      throw new Error('Invalid workspace capability');
    }
    roots.unregister(id);
    await updateSettings((s) => {
      s.workspaces = s.workspaces.filter((w) => w.id !== id);
      return s;
    });
  });
}
