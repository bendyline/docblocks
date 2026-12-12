import {
  getFileSystemProviderV2,
  moveFileSystemEntry,
  parseWorkspacePath,
  workspacePathBasename,
  type FileSystemProvider,
} from '@bendyline/docblocks/filesystem';

// Only for app-managed browser storage. The private folder stays out of search,
// task discovery and the file list. Each deletion has an independent destination.
const root = parseWorkspacePath('.docblocks/recently-deleted');
function storage(provider: FileSystemProvider) {
  const api = getFileSystemProviderV2(provider);
  if (!api) throw new Error('This workspace does not support recovery.');
  return api;
}

function location(id: string, original: string) {
  if (!/^\d{13}-[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid recovery entry.');
  const path = parseWorkspacePath(original);
  if (!path || path.split('/').some((segment) => segment.toLowerCase() === '.docblocks'))
    throw new Error('Invalid original location.');
  const directory = parseWorkspacePath(root + '/' + id);
  return {
    id,
    path,
    directory,
    stored: parseWorkspacePath(directory + '/data/' + workspacePathBasename(path)),
  };
}

export type DeletedItem = ReturnType<typeof location> & { kind: 'file' | 'directory' };

export async function moveToRecovery(
  provider: FileSystemProvider,
  original: string,
  kind: 'file' | 'directory',
) {
  const api = storage(provider);
  const item = location(Date.now() + '-' + crypto.randomUUID(), original);
  await api.writeFile(
    parseWorkspacePath(item.directory + '/path'),
    new TextEncoder().encode(item.path).buffer,
    { mode: 'create', createParents: true },
  );
  // Never clean up a failed move automatically. A partial move may contain
  // the only surviving copy of the file or its media.
  await moveFileSystemEntry(provider, item.path, item.stored, kind, { rewriteMarkdown: false });
}

export async function listDeleted(provider: FileSystemProvider): Promise<DeletedItem[]> {
  const api = storage(provider);
  if (!(await api.stat(root))) return [];
  const items: DeletedItem[] = [];
  for (const entry of await api.readDirectory(root)) {
    if (entry.kind !== 'directory' || !/^\d{13}-[a-f0-9-]{36}$/.test(entry.name)) continue;
    const marker = await api.readFile(parseWorkspacePath(entry.path + '/path'));
    if (!marker) continue;
    const item = location(
      entry.name,
      new TextDecoder('utf-8', { fatal: true }).decode(marker.data),
    );
    const stored = await api.stat(item.stored);
    if (stored) items.push({ ...item, kind: stored.kind });
  }
  return items.sort((a, b) => b.id.localeCompare(a.id));
}

export async function finishRecovery(
  provider: FileSystemProvider,
  item: DeletedItem,
  restore: boolean,
) {
  const api = storage(provider);
  const { directory, stored, path } = location(item.id, item.path);
  if (restore) {
    await moveFileSystemEntry(provider, stored, path, item.kind, { rewriteMarkdown: false });
    // The move is committed. Failure to remove the tiny metadata record
    // must not imply that restoring failed or delete residual data.
    await api
      .remove(parseWorkspacePath(directory + '/path'), { missing: 'ignore' })
      .catch(() => undefined);
    await api
      .remove(parseWorkspacePath(directory + '/data'), { missing: 'ignore' })
      .catch(() => undefined);
    await api.remove(directory, { missing: 'ignore' }).catch(() => undefined);
  } else {
    const entry = await api.stat(directory);
    if (!entry) throw new Error('Already removed.');
    await api.remove(directory, {
      missing: 'error',
      recursive: true,
      expectedVersion: entry.version,
    });
  }
}
