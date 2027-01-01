/**
 * Plain-language text for a document that couldn't be opened.
 *
 * Speaks from the filesystem error's stable code. The error's own message is
 * written for logs ("ETIMEDOUT: connection timed out, read") and stays on the
 * error for diagnostics.
 */

import { FsError } from '@bendyline/docblocks/filesystem';
import { syncServiceName } from './synced-storage.js';

export function openFailureText(
  error: unknown,
  name: string,
  workspaceLocation: string | null | undefined,
): string {
  const quoted = `“${name}”`;
  if (!(error instanceof FsError)) return `${quoted} couldn't be opened.`;
  switch (error.code) {
    case 'unavailable':
      return downloadFailureText(quoted, syncServiceName(workspaceLocation));
    case 'not-found':
      return `${quoted} isn't there anymore. It may have been moved or deleted.`;
    case 'permission-denied':
      return `DocBlocks doesn't have permission to open ${quoted}.`;
    case 'busy':
      return `Another app is using ${quoted}. Try again in a moment.`;
    case 'quota-exceeded':
      return `${quoted} is too large to open.`;
    case 'corrupt':
      return `${quoted} couldn't be read. It may be damaged.`;
    default:
      return `${quoted} couldn't be opened. Try again.`;
  }
}

/** The file is kept online by a sync service that couldn't supply it. */
function downloadFailureText(quoted: string, service: string | null): string {
  if (service === 'iCloud Drive') {
    return `${quoted} couldn't be downloaded from iCloud Drive. Check that you're online, then try again.`;
  }
  if (service !== null) {
    return `${quoted} couldn't be downloaded from ${service}. Check that ${service} is running and you're online, then try again.`;
  }
  return `${quoted} couldn't be downloaded. Check that you're online and that the app that syncs this folder is running, then try again.`;
}
