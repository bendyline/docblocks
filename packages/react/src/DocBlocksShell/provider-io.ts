/**
 * provider-io — small read/write helpers over a workspace provider's v2
 * implementation, for shell code that holds the text facade.
 *
 * Every built-in provider is a facade over a `FileSystemProviderV2`, so these
 * go straight to v2 (`requireFileSystemProviderV2`): one write path, explicit
 * modes, typed errors. They used to branch on whether a provider spoke v2.
 */

import {
  FsError,
  parseWorkspacePath,
  requireFileSystemProviderV2,
  type FileSystemProvider,
  type FileSystemVersion,
} from '@bendyline/docblocks/filesystem';

export async function providerEntryExists(
  provider: FileSystemProvider,
  path: string,
): Promise<boolean> {
  return (await requireFileSystemProviderV2(provider).stat(parseWorkspacePath(path))) !== null;
}

/**
 * Write text to `path`. `mode: 'create'` refuses to clobber an existing entry,
 * raising an `already-exists` `FsError`, so callers can rely on it to protect
 * a user's document.
 */
export async function writeProviderText(
  provider: FileSystemProvider,
  path: string,
  content: string,
  mode: 'upsert' | 'create' = 'upsert',
): Promise<FileSystemVersion> {
  const written = await requireFileSystemProviderV2(provider).writeFile(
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

/** Read a file's bytes, or null when it is missing. */
export async function readProviderBinary(
  provider: FileSystemProvider,
  path: string,
): Promise<ArrayBuffer | null> {
  return (
    (await requireFileSystemProviderV2(provider).readFile(parseWorkspacePath(path)))?.data ?? null
  );
}

export async function removeProviderEntry(
  provider: FileSystemProvider,
  path: string,
): Promise<void> {
  await requireFileSystemProviderV2(provider).remove(parseWorkspacePath(path), {
    recursive: true,
    missing: 'ignore',
  });
}

/** Fill an import's empty reservation only while the caller still owns it. */
export async function replaceReservedProviderText(
  provider: FileSystemProvider,
  path: string,
  version: FileSystemVersion | undefined,
  content: string,
): Promise<void> {
  if (version === undefined) {
    throw new FsError('conflict', 'Missing document reservation version.', {
      operation: 'write',
      path,
    });
  }
  await requireFileSystemProviderV2(provider).writeFile(
    parseWorkspacePath(path),
    new TextEncoder().encode(content),
    { mode: 'replace', expectedVersion: version },
  );
}
