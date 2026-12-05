import type { DocumentAutoSavePacing } from '@bendyline/docblocks/document';

/** Saving twice a second suits storage that only this app writes to. */
export const LOCAL_AUTOSAVE_PACING: DocumentAutoSavePacing = Object.freeze({ delayMs: 500 });

/**
 * A sync service keeps a version for every save and uploads each one. A
 * longer pause means fewer versions for two devices to collide over, and the
 * limit means steady typing is still on disk within a few seconds. Unsaved
 * text is journaled as it is typed either way, so nothing waits on this to be
 * safe from a crash.
 */
export const SYNCED_AUTOSAVE_PACING: DocumentAutoSavePacing = Object.freeze({
  delayMs: 1_500,
  maxWaitMs: 8_000,
});

/** Folder names the common sync clients use, as they appear in a workspace's location. */
const SYNCED_LOCATION =
  /(?:^|[\\/ ])(?:iCloud Drive|Mobile Documents|com~apple~CloudDocs|CloudStorage|OneDrive(?: - [^\\/]+)?|Dropbox|Google Drive|GoogleDrive|My Drive|Box|pCloud ?Drive|Nextcloud|Syncthing)(?:[\\/ ]|$)/iu;

/**
 * Whether a workspace's location looks like a folder a sync service looks
 * after. A guess from the location alone: a miss costs nothing but a save
 * that is more eager than it needs to be.
 */
export function isLikelySyncedLocation(location: string | null | undefined): boolean {
  return typeof location === 'string' && SYNCED_LOCATION.test(location);
}

/**
 * Folder names that say which service syncs a location, and that service's
 * name. The clients spell these exactly (OneDrive-Personal, "OneDrive -
 * Contoso", "Dropbox (Personal)", GoogleDrive-<account>), so a project
 * folder such as dropbox-clone does not match.
 */
const SYNC_SERVICE_FOLDERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:iCloud ?Drive|Mobile Documents|com~apple~CloudDocs)$/u, 'iCloud Drive'],
  [/^OneDrive(?:-.+| - .+)?$/u, 'OneDrive'],
  [/^Dropbox(?:-.+| \(.+\))?$/u, 'Dropbox'],
  [/^(?:GoogleDrive-.+|Google Drive|My Drive)$/u, 'Google Drive'],
];

/**
 * The name of the service that syncs a workspace's location, such as
 * "OneDrive" for ~/Library/CloudStorage/OneDrive-Personal/notes, or null
 * when the location doesn't say.
 */
export function syncServiceName(location: string | null | undefined): string | null {
  if (typeof location !== 'string') return null;
  for (const folder of location.split(/[\\/]/u)) {
    for (const [pattern, name] of SYNC_SERVICE_FOLDERS) {
      if (pattern.test(folder)) return name;
    }
  }
  return null;
}

/**
 * How eagerly to save in a workspace. Phones and tablets always take the
 * calmer pacing: their folders are iCloud Drive or another app's file
 * provider, and every save there is a coordinated write.
 */
export function autoSavePacingFor(workspace: {
  location: string | null | undefined;
  mobile: boolean;
}): DocumentAutoSavePacing {
  return workspace.mobile || isLikelySyncedLocation(workspace.location)
    ? SYNCED_AUTOSAVE_PACING
    : LOCAL_AUTOSAVE_PACING;
}
