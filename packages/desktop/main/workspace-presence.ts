/**
 * Whether a persisted workspace's folder is still there. Only a definite
 * absence counts as missing: a folder that cannot be read (permissions, a
 * sandbox) or does not answer in time (an unreachable network share) may
 * still exist, and is reported as present.
 */
import fs from 'node:fs/promises';

/** Long enough for a sleeping disk, short enough that one dead share cannot stall the list. */
export const WORKSPACE_PRESENCE_TIMEOUT_MS = 1_500;

const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR']);

export interface WorkspacePresenceOptions {
  readonly timeoutMs?: number;
  /** Replaces `fs.stat` in tests. */
  readonly stat?: (rootPath: string) => Promise<{ isDirectory(): boolean }>;
}

export async function isWorkspaceFolderMissing(
  rootPath: string,
  options: WorkspacePresenceOptions = {},
): Promise<boolean> {
  const stat = options.stat ?? ((target: string) => fs.stat(target));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), options.timeoutMs ?? WORKSPACE_PRESENCE_TIMEOUT_MS);
  });
  const checked = stat(rootPath).then(
    (stats) => !stats.isDirectory(),
    (error: unknown) => ABSENT_CODES.has((error as NodeJS.ErrnoException | null)?.code ?? ''),
  );
  try {
    return await Promise.race([checked, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The ids of `workspaces` whose folder is missing, checked all at once. */
export async function missingWorkspaceIds(
  workspaces: ReadonlyArray<{ readonly id: string; readonly rootPath: string }>,
  options: WorkspacePresenceOptions = {},
): Promise<string[]> {
  const checked = await Promise.all(
    workspaces.map(async ({ id, rootPath }) =>
      (await isWorkspaceFolderMissing(rootPath, options)) ? id : null,
    ),
  );
  return checked.filter((id): id is string => id !== null);
}
