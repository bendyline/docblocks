/**
 * provider-io — small read/write helpers over a `FileSystemProvider` that
 * paper over the v1/v2 provider split.
 *
 * These used to be module-private to `DocBlocksShell.tsx`; they moved here so
 * `import-files.ts` can share them rather than growing a second copy of the
 * "does this provider speak v2?" branch.
 */

import {
  FsError,
  getFileSystemProviderV2,
  parseWorkspacePath,
  type FileSystemProvider,
  type FileSystemVersion,
} from '@bendyline/docblocks/filesystem';

export async function providerEntryExists(
  provider: FileSystemProvider,
  path: string,
): Promise<boolean> {
  const providerV2 = getFileSystemProviderV2(provider);
  return providerV2
    ? (await providerV2.stat(parseWorkspacePath(path))) !== null
    : provider.exists(path);
}

/**
 * Write text to `path`. `mode: 'create'` refuses to clobber an existing entry,
 * raising an `already-exists` `FsError` -- the same contract on both provider
 * generations, so callers can rely on it to protect a user's document.
 */
export async function writeProviderText(
  provider: FileSystemProvider,
  path: string,
  content: string,
  mode: 'upsert' | 'create' = 'upsert',
): Promise<FileSystemVersion | undefined> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (providerV2) {
    const written = await providerV2.writeFile(
      parseWorkspacePath(path),
      new TextEncoder().encode(content),
      {
        mode,
        createParents: true,
        expectedVersion: mode === 'create' ? null : undefined,
      },
    );
    return written.version;
  }
  if (mode === 'create' && (await provider.exists(path))) {
    throw new FsError('already-exists', 'File already exists.', { operation: 'write', path });
  }
  await provider.writeFile(path, content);
  return undefined;
}

export async function removeProviderEntry(
  provider: FileSystemProvider,
  path: string,
): Promise<void> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (providerV2) {
    await providerV2.remove(parseWorkspacePath(path), { recursive: true, missing: 'ignore' });
    return;
  }
  await provider.delete(path);
}

/** Fill an import's empty reservation only while the caller still owns it. */
export async function replaceReservedProviderText(
  provider: FileSystemProvider,
  path: string,
  version: FileSystemVersion | undefined,
  content: string,
): Promise<void> {
  const v2 = getFileSystemProviderV2(provider);
  if (v2) {
    if (version === undefined) {
      throw new FsError('conflict', 'Missing document reservation version.', {
        operation: 'write',
        path,
      });
    }
    await v2.writeFile(parseWorkspacePath(path), new TextEncoder().encode(content), {
      mode: 'replace',
      expectedVersion: version,
    });
    return;
  }
  // Legacy providers may offer a content precondition instead of a version.
  if (provider.commitFile) {
    if ((await provider.commitFile(path, content, '')).status === 'committed') return;
  } else if ((await provider.readFile(path)) === '') {
    await writeProviderText(provider, path, content);
    return;
  }
  throw new FsError('conflict', 'The reserved document changed during import.', {
    operation: 'write',
    path,
  });
}
