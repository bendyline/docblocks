/**
 * The identity this Electron main process serves. Main's modules read the
 * product name, renderer origin, deep-link scheme and Gezel app id from here
 * rather than spelling them, so the platform code around them stays generic
 * (docs/architecture/layers.md).
 */

import { DOCBLOCKS_APP_IDENTITY, type AppIdentity } from '@bendyline/docblocks/host';

export const APP: AppIdentity = DOCBLOCKS_APP_IDENTITY;
