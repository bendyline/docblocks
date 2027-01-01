/**
 * Who the app is, to the parts of it that are not DocBlocks-specific.
 *
 * The Electron main process, the preload and the host contract are platform
 * code: windows, storage, IPC, recovery, updates. Only a handful of values in
 * them say which app they are serving. They live here, so an app built on the
 * same pattern changes one value instead of finding literals across main
 * (docs/architecture/layers.md). Packaging identity (bundle id, signing,
 * store listings) stays in `packages/desktop/electron-builder.yml` and the
 * Capacitor projects.
 */

export interface AppIdentity {
  /** In window titles, the app menu, the tray, and dialogs main shows. */
  readonly productName: string;
  /** The packaged renderer's origin is `app://<rendererHost>`. */
  readonly rendererHost: string;
  /** Deep links: `<deepLinkScheme>://open?path=…`. Also declared in electron-builder.yml. */
  readonly deepLinkScheme: string;
  /** The id this app registers with Gezel, and its private Gezel service's folder name. */
  readonly gezelAppId: string;
  /** Folder made for the default workspace under Documents or iCloud Drive. */
  readonly documentsFolderName: string;
}

export const DOCBLOCKS_APP_IDENTITY: AppIdentity = Object.freeze({
  productName: 'DocBlocks',
  rendererHost: 'docblocks',
  deepLinkScheme: 'docblocks',
  gezelAppId: 'docblocks',
  documentsFolderName: 'DocBlocks',
});

/** The page the packaged app loads first. */
export function rendererEntryUrl(identity: AppIdentity): string {
  return `app://${identity.rendererHost}/index.html`;
}
