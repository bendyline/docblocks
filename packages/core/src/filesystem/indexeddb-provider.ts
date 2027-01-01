/**
 * The text facade over the revisioned IndexedDB authority.
 *
 * The old `fs:*` namespace is migration input only. All storage behaviour is
 * `IndexedDBFileSystemProviderV2`'s; this class only names the database and
 * adds the shared text facade.
 */

import {
  RawIndexedDBFileSystemStore,
  indexedDBWorkspaceDatabaseName,
  type IndexedDBFileSystemStore,
} from './indexeddb-store.js';
import { IndexedDBFileSystemProviderV2 } from './indexeddb-provider-v2.js';
import { FileSystemTextFacade } from './text-facade.js';

export interface IndexedDBFileSystemProviderOptions {
  /** Injectable transaction store for deterministic fault/concurrency tests. */
  store?: IndexedDBFileSystemStore;
  /** Injectable metadata clock. */
  now?: () => Date;
}

export class IndexedDBFileSystemProvider extends FileSystemTextFacade<IndexedDBFileSystemProviderV2> {
  public constructor(id: string, label: string, options: IndexedDBFileSystemProviderOptions = {}) {
    const store =
      options.store ?? new RawIndexedDBFileSystemStore(indexedDBWorkspaceDatabaseName(id), 'files');
    super(
      new IndexedDBFileSystemProviderV2(id, label, {
        store,
        now: options.now,
        closeStoreOnDispose: true,
      }),
    );
  }

  /**
   * Release the database connection after accepted work settles. Later calls
   * reject with `disposed`, which the v2 provider reports for every operation.
   */
  public dispose(): Promise<void> {
    return this.v2.dispose();
  }
}
