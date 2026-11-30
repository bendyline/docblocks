/**
 * What the operating system calls its file manager, for labels such as the
 * explorer's "Open this folder in Finder" button. Matches the desktop app
 * menu, which says Finder on macOS and Explorer on Windows.
 */

export type FileManagerName = 'Finder' | 'Explorer' | 'your file manager';

/** Names the file manager for a `navigator.platform`-style string. */
export function fileManagerName(platform: string): FileManagerName {
  if (/Mac|iPhone|iPad|iPod/u.test(platform)) return 'Finder';
  if (/Win/u.test(platform)) return 'Explorer';
  return 'your file manager';
}

/** The file manager of the platform this page is running on. */
export function currentFileManagerName(): FileManagerName {
  if (typeof navigator === 'undefined') return 'your file manager';
  return fileManagerName(navigator.platform || navigator.userAgent);
}
