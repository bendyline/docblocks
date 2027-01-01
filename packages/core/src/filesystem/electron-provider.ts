/**
 * ElectronFileSystemProvider — the text facade for a desktop workspace folder.
 *
 * Kept so the published `@bendyline/docblocks/filesystem/electron` entry still
 * works. It is the host facade under another name: every operation goes
 * through the host's `fsV2` bridge, scoped to the main-owned workspace id.
 * The text-only `fs` IPC bridge it once used has been removed.
 *
 * This file has no Electron dependency — it relies on the `docBlocksHost`
 * global installed by the preload script.
 */

import { ElectronFileSystemProviderV2 } from './electron-provider-v2.js';
import { HostFileSystemProvider } from './host-provider.js';

export { isElectronHost } from '../host/index.js';

/** @deprecated Use `HostFileSystemProvider` from `@bendyline/docblocks/filesystem/host`. */
export class ElectronFileSystemProvider extends HostFileSystemProvider {
  declare public readonly v2: ElectronFileSystemProviderV2;

  public constructor(id: string, label: string, rootPath: string) {
    super(id, label, rootPath, undefined, new ElectronFileSystemProviderV2(id, label, rootPath));
  }
}
