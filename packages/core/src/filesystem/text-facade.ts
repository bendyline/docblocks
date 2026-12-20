/**
 * The text facade: the `FileSystemProvider` API, implemented once, over any
 * `FileSystemProviderV2`.
 *
 * The v2 provider is the storage contract: bytes, versions, typed errors,
 * explicit mutation modes. This class adds nothing to it but convenience: text
 * in and out, parents created on write, a missing folder listed as empty. Every
 * built-in v1 class (memory, IndexedDB, browser folder, native host, Electron)
 * is this facade around its v2 provider, so there is one write path per
 * backend and one set of v1 semantics. Do not give a backend its own v1 code:
 * put backend behaviour in its v2 provider, which every backend's conformance
 * suite checks.
 */

import { FsError, type FsOperation } from './fs-error.js';
import type {
  FileCommitResult,
  FileMeta,
  FileSystemEntry,
  FileSystemProviderWithV2,
} from './types.js';
import { decodeUtf8Text } from './utf8.js';
import type { FileSystemProviderV2 } from './v2.js';
import { parseWorkspacePath, type WorkspacePath } from './workspace-path.js';

export class FileSystemTextFacade<
  V extends FileSystemProviderV2 = FileSystemProviderV2,
> implements FileSystemProviderWithV2 {
  public readonly id: string;
  public readonly label: string;

  public constructor(public readonly v2: V) {
    this.id = v2.id;
    this.label = v2.label;
  }

  public async readFile(path: string): Promise<string | null> {
    const canonical = this.path(path);
    const read = await this.v2.readFile(canonical);
    return read ? this.decode(read.data, canonical, 'read') : null;
  }

  public async writeFile(path: string, content: string): Promise<void> {
    await this.v2.writeFile(this.path(path), new TextEncoder().encode(content), {
      createParents: true,
    });
  }

  /**
   * Replace the text only while it is still `expectedContent`, or already the
   * new content (a retried save that landed before its answer was lost).
   */
  public async commitFile(
    path: string,
    content: string,
    expectedContent: string | null,
  ): Promise<FileCommitResult> {
    const canonical = this.path(path);
    const current = await this.v2.readFile(canonical);
    const currentContent = current ? this.decode(current.data, canonical, 'write') : null;
    if (currentContent !== expectedContent && currentContent !== content) {
      return {
        status: 'conflict',
        content: currentContent,
        version: current?.entry.version ?? null,
      };
    }
    try {
      const committed = await this.v2.writeFile(canonical, new TextEncoder().encode(content), {
        createParents: true,
        expectedVersion: current?.entry.version ?? null,
      });
      return { status: 'committed', version: committed.version };
    } catch (error: unknown) {
      if (!(error instanceof FsError) || error.code !== 'conflict') throw error;
      const latest = await this.v2.readFile(canonical);
      return {
        status: 'conflict',
        content: latest ? this.decode(latest.data, canonical, 'write') : null,
        version: latest?.entry.version ?? null,
      };
    }
  }

  public async delete(path: string): Promise<void> {
    await this.v2.remove(this.path(path), { recursive: true, missing: 'ignore' });
  }

  public async rename(oldPath: string, newPath: string): Promise<void> {
    await this.v2.move(this.path(oldPath), this.path(newPath), { createParents: true });
  }

  /** Immediate children; a folder that is not there lists as empty, as v1 always did. */
  public async readDirectory(path: string): Promise<FileSystemEntry[]> {
    try {
      const entries = await this.v2.readDirectory(this.path(path));
      return entries.map((entry) => ({ kind: entry.kind, name: entry.name, path: entry.path }));
    } catch (error: unknown) {
      if (error instanceof FsError && error.code === 'not-found') return [];
      throw error;
    }
  }

  public async exists(path: string): Promise<boolean> {
    return (await this.v2.stat(this.path(path))) !== null;
  }

  public async createDirectory(path: string): Promise<void> {
    await this.v2.createDirectory(this.path(path), { createParents: true, mode: 'ensure' });
  }

  public async stat(path: string): Promise<FileMeta | null> {
    const entry = await this.v2.stat(this.path(path));
    if (!entry || entry.kind !== 'file') return null;
    return {
      name: entry.name,
      path: entry.path,
      size: entry.size,
      lastModified: entry.lastModified,
    };
  }

  public async readBinary(path: string): Promise<ArrayBuffer | null> {
    return (await this.v2.readFile(this.path(path)))?.data ?? null;
  }

  public async writeBinary(path: string, data: ArrayBuffer | Uint8Array): Promise<void> {
    await this.v2.writeFile(this.path(path), data, { createParents: true });
  }

  /**
   * Canonicalize only. Root policy belongs to the v2 provider: it accepts the
   * root where the root is a legitimate target and rejects it everywhere else.
   */
  protected path(path: string): WorkspacePath {
    return parseWorkspacePath(path);
  }

  /**
   * Stored bytes may not be valid UTF-8. A lossy decode would hand back
   * replacement characters that a later save writes over the original bytes,
   * so the fault is surfaced instead.
   */
  protected decode(data: ArrayBuffer, path: WorkspacePath, operation: FsOperation): string {
    return decodeUtf8Text(data, { label: 'The file', operation, path });
  }
}
