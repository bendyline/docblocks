import { maybeGetDocBlocksHost } from '../host/index.js';
import { ELECTRON_FILE_SYSTEM_V2_CAPABILITIES } from '../host/filesystem-v2.js';
import { HostFileSystemProviderV2, type HostFileSystemClientOptions } from './host-provider-v2.js';
import { FileSystemTextFacade } from './text-facade.js';

/** The text facade over a native host's storage bridge (`host.fsV2`): desktop and phones. */
export class HostFileSystemProvider extends FileSystemTextFacade<HostFileSystemProviderV2> {
  public constructor(
    id: string,
    label: string,
    private readonly rootPath: string,
    options?: HostFileSystemClientOptions,
    /** A client built by a subclass; the facade then uses it instead of making one. */
    client?: HostFileSystemProviderV2,
  ) {
    const host = maybeGetDocBlocksHost()?.fsV2;
    super(
      client ??
        new HostFileSystemProviderV2(
          id,
          label,
          rootPath,
          options ?? {
            capabilities: host?.capabilitiesFor?.(id) ?? ELECTRON_FILE_SYSTEM_V2_CAPABILITIES,
            limits: host?.transferLimits,
          },
        ),
    );
  }

  public getRootPath(): string {
    return this.rootPath;
  }
}
