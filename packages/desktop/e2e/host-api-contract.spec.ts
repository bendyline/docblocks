import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.js';

test('shows native path actions in a file context menu', async ({ launchApp, workspaceDir }) => {
  fs.writeFileSync(path.join(workspaceDir, 'native-actions.md'), '# Native actions\n');

  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  const row = window.locator('.db-tree-row').filter({ hasText: 'native-actions' });
  await expect(row).toBeVisible();
  const fileManager =
    process.platform === 'darwin'
      ? 'Finder'
      : process.platform === 'win32'
        ? 'Explorer'
        : 'your file manager';
  await expect(
    window.getByRole('button', { name: `Open this folder in ${fileManager}`, exact: true }),
  ).toBeVisible();
  await row.click({ button: 'right' });

  const menu = window.getByRole('menu', { name: 'Actions for native-actions.md' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Rename',
    'Pin',
    'Open containing folder',
    'Copy full path',
    // Any Markdown document can be given a due date, category or tags.
    'Add a due date or tags',
    'Delete',
  ]);
});

test('preload exposes the complete typed host and reaches representative IPC handlers', async ({
  launchApp,
  workspaceDir,
}) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });

  const contract = await window.evaluate(async () => {
    const host = (globalThis as { docBlocksHost?: Record<string, unknown> }).docBlocksHost;
    if (!host) throw new Error('Desktop host is unavailable');
    const functionKeys = (value: unknown) => {
      if (!value || typeof value !== 'object') return [];
      return Object.entries(value)
        .filter((entry) => typeof entry[1] === 'function')
        .map((entry) => entry[0])
        .sort();
    };
    const typedHost = host as {
      env: { platform: string; appVersion: string; isDev: boolean };
      fsV2: {
        writeFile(
          instanceId: string,
          path: string,
          data: Uint8Array,
          options?: { createParents?: boolean },
        ): Promise<{ ok: boolean }>;
        readFile(
          instanceId: string,
          path: string,
        ): Promise<{ ok: boolean; value?: { data: ArrayBuffer } | null }>;
        remove(instanceId: string, path: string, options?: object): Promise<{ ok: boolean }>;
        open(request: {
          instanceId: string;
          providerId: string;
          label: string;
        }): Promise<{ ok: boolean }>;
        readDirectory(
          instanceId: string,
          path: string,
        ): Promise<{ ok: boolean; value?: unknown[] }>;
        beginEnumerate(
          instanceId: string,
          path: string,
        ): Promise<{
          ok: boolean;
          value?: { cursor: string | null; page: { entries: { path: string }[] } };
        }>;
        closeEnumerate(instanceId: string, cursor: string): Promise<{ ok: boolean }>;
        dispose(instanceId: string): Promise<{ ok: boolean }>;
      };
      workspaces: {
        getDefault(): Promise<{ id: string; rootPath: string }>;
      };
      shell: {
        openExternal(url: string): Promise<void>;
        openWorkspaceFolder(workspaceId: string): Promise<void>;
      };
      clipboard: {
        writeText(text: string): Promise<void>;
        writeWorkspacePath(workspaceId: string, workspacePath: string): Promise<void>;
      };
      external: { readText(resourceId: string): Promise<unknown> };
      git: { capabilities(): Promise<{ gitAvailable: boolean }> };
      ffmpeg: { available(): Promise<boolean>; version(): Promise<string | null> };
      updater: { getVersion(): Promise<string> };
    };

    const workspace = await typedHost.workspaces.getDefault();
    const instanceId = `contract-${Date.now()}`;
    const opened = await typedHost.fsV2.open({
      instanceId,
      providerId: workspace.id,
      label: 'Contract workspace',
    });
    // A round trip through the one storage bridge the desktop exposes.
    let roundTrip: string | null = null;
    if (opened.ok) {
      const bytes = new TextEncoder().encode('# IPC contract\n');
      await typedHost.fsV2.writeFile(instanceId, 'contract-fixture.md', bytes, {
        createParents: true,
      });
      const read = await typedHost.fsV2.readFile(instanceId, 'contract-fixture.md');
      roundTrip = read.ok && read.value ? new TextDecoder().decode(read.value.data) : null;
      await typedHost.fsV2.remove(instanceId, 'contract-fixture.md');
    }
    const root = opened.ok
      ? await typedHost.fsV2.readDirectory(instanceId, '')
      : { ok: false, value: undefined };
    // The recursive metadata listing crosses the same bridge in pages.
    const enumerated = opened.ok
      ? await typedHost.fsV2.beginEnumerate(instanceId, '')
      : { ok: false, value: undefined };
    const enumerateCursor = enumerated.value?.cursor ?? null;
    const enumerateClosed =
      enumerateCursor === null
        ? { ok: true }
        : await typedHost.fsV2.closeEnumerate(instanceId, enumerateCursor);
    const disposed = opened.ok ? await typedHost.fsV2.dispose(instanceId) : { ok: false };

    const rejected: string[] = [];
    for (const [label, operation] of [
      ['external', () => typedHost.external.readText('unknown-grant')],
      ['shell', () => typedHost.shell.openExternal('javascript:alert(1)')],
      ['shell-folder', () => typedHost.shell.openWorkspaceFolder('unknown-workspace')],
      ['clipboard', () => typedHost.clipboard.writeText('\0')],
      ['clipboard-path', () => typedHost.clipboard.writeWorkspacePath('unknown-workspace', '')],
    ] as const) {
      try {
        await operation();
      } catch {
        rejected.push(label);
      }
    }

    return {
      topLevel: Object.keys(host).sort(),
      env: typedHost.env,
      methods: Object.fromEntries(
        [
          'fsV2',
          'external',
          'workspaces',
          'shell',
          'clipboard',
          'exports',
          'ffmpeg',
          'git',
          'updater',
          'lifecycle',
          'menu',
          'ai',
          'speech',
          'embeddings',
          'notifications',
          'diagnostics',
        ].map((key) => [key, functionKeys(host[key])]),
      ),
      aiImages: functionKeys((host.ai as Record<string, unknown> | undefined)?.images),
      workspace,
      roundTrip,
      opened,
      root,
      enumerated: {
        ok: enumerated.ok,
        entries: Array.isArray(enumerated.value?.page.entries)
          ? enumerated.value.page.entries.length
          : -1,
      },
      enumerateClosed,
      disposed,
      rejected,
      git: await typedHost.git.capabilities(),
      ffmpegAvailable: await typedHost.ffmpeg.available(),
      ffmpegVersion: await typedHost.ffmpeg.version(),
      updaterVersion: await typedHost.updater.getVersion(),
    };
  });

  expect(contract.topLevel).toEqual([
    'ai',
    'clipboard',
    'diagnostics',
    'embeddings',
    'env',
    'exports',
    'external',
    'ffmpeg',
    'fsV2',
    'git',
    'lifecycle',
    'menu',
    'notifications',
    'onMenuCommand',
    'onOpenRequest',
    'shell',
    'speech',
    'updater',
    'workspaces',
  ]);
  // No text `fs` bridge: storage crosses only as fsV2.
  expect(contract.topLevel).not.toContain('fs');
  expect(contract.methods.diagnostics).toEqual(['log', 'revealLogs']);
  expect(contract.methods.fsV2).toEqual([
    'beginEnumerate',
    'beginRead',
    'beginWrite',
    'closeEnumerate',
    'closeTransfer',
    'continueEnumerate',
    'createDirectory',
    'dispose',
    'finishWrite',
    'move',
    'onWatchMessage',
    'open',
    'readChunk',
    'readDirectory',
    'readFile',
    'remove',
    'snapshot',
    'stat',
    'watchSubscribe',
    'watchUnsubscribe',
    'writeChunk',
    'writeFile',
  ]);
  expect(contract.methods.external).toEqual([
    'commitBinary',
    'commitText',
    'readBinary',
    'readRelativeMedia',
    'readText',
    'revoke',
    'writeBinary',
    'writeText',
  ]);
  expect(contract.methods.workspaces).toEqual([
    'getDefault',
    'list',
    'listMissing',
    'pickFolder',
    'register',
    'unregister',
  ]);
  expect(contract.methods.shell).toEqual(['openExternal', 'openWorkspaceFolder', 'revealInFolder']);
  expect(contract.methods.clipboard).toEqual(['writeText', 'writeWorkspacePath']);
  expect(contract.methods.exports).toEqual([
    'beginSave',
    'closeTransfer',
    'finishSave',
    'openSaved',
    'pickTarget',
    'resolveTarget',
    'save',
    'writeChunk',
  ]);
  expect(contract.methods.ffmpeg).toEqual(['available', 'version']);
  expect(contract.methods.updater).toEqual([
    'checkForUpdates',
    'getVersion',
    'onStatus',
    'quitAndInstall',
  ]);
  expect(contract.methods.lifecycle).toEqual([
    'onCancelClose',
    'onPrepareClose',
    'onResume',
    'requestWindowClose',
  ]);
  expect(contract.methods.menu).toEqual(['getTrayEnabled', 'setPinnedDocuments', 'setTrayEnabled']);
  // The core AI group: workspace search and the deprecated speech members are
  // optional members this host does not implement. Images is a namespace of
  // its own, pinned below.
  expect(contract.methods.ai).toEqual([
    'availableModels',
    'chat',
    'checkFacts',
    'connect',
    'deviceFit',
    'disconnect',
    'getPreferences',
    'installModel',
    'models',
    'onStatus',
    'providerInstalled',
    'runTurn',
    'setPreferences',
    'status',
  ]);
  expect(contract.aiImages).toEqual([
    'access',
    'generate',
    'getPreferences',
    'installModel',
    'installStyle',
    'models',
    'onAccess',
    'removeModel',
    'removeStyle',
    'requestAccess',
    'setPreferences',
    'styles',
  ]);
  // Both engines are present: the fixture runs the source app against the fake
  // whisper-server and narration utility.
  expect(contract.methods.speech).toEqual([
    'catalog',
    'getPreferences',
    'installModel',
    'onStatus',
    'prepare',
    'removeModel',
    'setPreferences',
    'status',
    'synthesize',
    'transcribe',
  ]);
  // The fixture runs the stand-in embedding utility, so semantic search is present.
  expect(contract.methods.embeddings).toEqual(['embed', 'status', 'tokenizer']);
  expect(contract.methods.notifications).toEqual([
    'requestPermission',
    'setBadge',
    'status',
    'syncReminders',
  ]);
  expect(contract.methods.git).toEqual([
    'capabilities',
    'checkoutBranch',
    'clone',
    'commit',
    'commitFiles',
    'createBranch',
    'createPullRequest',
    'detectRepo',
    'discard',
    'fetch',
    'grantExpandedRepo',
    'init',
    'listBranches',
    'listRemotes',
    'log',
    'onStatusChanged',
    'pull',
    'push',
    'readFileAtRevision',
    'stage',
    'status',
    'unstage',
  ]);
  expect(contract.workspace.rootPath).toBe(workspaceDir);
  expect(contract.roundTrip).toBe('# IPC contract\n');
  expect(contract.opened.ok).toBe(true);
  expect(contract.root.ok).toBe(true);
  expect(contract.enumerated.ok).toBe(true);
  expect(contract.enumerated.entries).toBeGreaterThanOrEqual(0);
  expect(contract.enumerateClosed.ok).toBe(true);
  expect(contract.disposed.ok).toBe(true);
  expect(contract.rejected).toEqual([
    'external',
    'shell',
    'shell-folder',
    'clipboard',
    'clipboard-path',
  ]);
  expect(typeof contract.git.gitAvailable).toBe('boolean');
  expect(typeof contract.ffmpegAvailable).toBe('boolean');
  expect(
    contract.ffmpegVersion === null || contract.ffmpegVersion.startsWith('ffmpeg version'),
  ).toBe(true);
  expect(contract.updaterVersion).toMatch(/^\d+\.\d+\.\d+/u);
});
