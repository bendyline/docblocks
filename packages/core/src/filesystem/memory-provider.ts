/**
 * In-memory filesystem used by transient loose-file and DBK workspaces.
 *
 * MemoryFileSystemProviderV2 is authoritative. This class is the shared text
 * facade over it, plus what only memory needs: synchronous seeding, whole-tree
 * snapshots for DBK import, and keeping whether a file was written as text or
 * bytes so a DBK export writes it back the same way.
 */

import { FsError, type FsOperation } from './fs-error.js';
import {
  MemoryFileSystemProviderV2,
  type MemoryFileSystemV2ReplacementFile,
} from './memory-provider-v2.js';
import { FileSystemTextFacade } from './text-facade.js';
import type { FileCommitResult } from './types.js';
import { parseWorkspacePath, type WorkspacePath } from './workspace-path.js';
import { decodeUtf8Text } from './utf8.js';

export type MemoryFileSystemSnapshotFile =
  | {
      readonly kind: 'text';
      readonly path: string;
      readonly content: string;
    }
  | {
      readonly kind: 'binary';
      readonly path: string;
      readonly data: ArrayBuffer | Uint8Array;
    };

/** Complete provider-relative state for a transient memory workspace. */
export interface MemoryFileSystemSnapshot {
  readonly files: readonly MemoryFileSystemSnapshotFile[];
  readonly directories?: readonly string[];
}

function canonicalPath(path: string): WorkspacePath {
  return parseWorkspacePath(path);
}

/**
 * Canonicalize and reject the root eagerly.
 *
 * Only the synchronous staging entry points need this: they must validate every
 * input before `replaceState` swaps the tree, so they cannot rely on the v2
 * authority to reject the root mid-swap. The async provider methods pass paths
 * straight through, letting v2 state root policy once for every facade.
 */
function entryPath(path: string, operation: FsOperation): WorkspacePath {
  const canonical = canonicalPath(path);
  if (!canonical) {
    throw new FsError('invalid-path', 'The workspace root is not a file entry.', {
      operation,
      path,
    });
  }
  return canonical;
}

/**
 * Byte-authoritative entries may hold payloads that are not valid UTF-8. A
 * lossy decode would hand the caller replacement characters that a later save
 * writes back over the user's original bytes, so surface the fault instead.
 */
function decode(data: ArrayBuffer, path?: WorkspacePath): string {
  return decodeUtf8Text(data, { label: 'The file', operation: 'read', path });
}

/**
 * Legacy facade over the correctness-first memory provider.
 *
 * Synchronous seed/snapshot replacement methods remain because DBK import
 * fully stages external bytes before publishing one atomic in-memory swap.
 */
export class MemoryFileSystemProvider extends FileSystemTextFacade<MemoryFileSystemProviderV2> {
  public constructor(id: string, label: string) {
    super(new MemoryFileSystemProviderV2(id, label));
  }

  /** Monotonic version of the complete in-memory tree. */
  public get treeVersion(): number {
    return this.v2.mutationRevision;
  }

  /** Capture an owned deterministic copy of the complete transient tree. */
  public captureContents(): MemoryFileSystemSnapshot {
    const state = this.v2.captureState();
    return {
      files: state.files.map((file) =>
        file.payloadKind === 'text'
          ? { kind: 'text' as const, path: file.path, content: decode(file.data, file.path) }
          : { kind: 'binary' as const, path: file.path, data: file.data.slice(0) },
      ),
      directories: [...state.directories],
    };
  }

  /** Atomically replace the complete tree after validating and owning all input. */
  public replaceContents(snapshot: MemoryFileSystemSnapshot, expectedTreeVersion?: number): void {
    const files: MemoryFileSystemV2ReplacementFile[] = snapshot.files.map((file) => ({
      path: entryPath(file.path, 'write'),
      payloadKind: file.kind,
      data: file.kind === 'text' ? new TextEncoder().encode(file.content) : file.data,
    }));
    const directories = (snapshot.directories ?? []).map((path) =>
      entryPath(path, 'create-directory'),
    );
    this.v2.replaceState({ files, directories }, expectedTreeVersion);
  }

  /** Seed synchronously before publishing a transient provider to consumers. */
  public seedText(path: string, content: string): void {
    this.v2.seedText(entryPath(path, 'write'), content);
  }

  /** Recorded as text, so a DBK export writes it back as text. */
  public override async writeFile(path: string, content: string): Promise<void> {
    await this.v2.writeText(canonicalPath(path), content, { createParents: true });
  }

  public override commitFile(
    path: string,
    content: string,
    expectedContent: string | null,
  ): Promise<FileCommitResult> {
    return this.v2.commitText(canonicalPath(path), content, expectedContent);
  }

  /**
   * Every stored file is bytes, so every stored file is readable as binary.
   * `payloadKind` records how a file was written for DBK export fidelity; it is
   * not a filter. Gating on it made `readBinary` report an existing text file as
   * missing, which no other provider does and which callers read as "no file".
   */
  public override async readBinary(path: string): Promise<ArrayBuffer | null> {
    return this.v2.readCompatibilityFile(canonicalPath(path))?.data ?? null;
  }

  public override async writeBinary(path: string, data: ArrayBuffer | Uint8Array): Promise<void> {
    await this.v2.writeBinary(canonicalPath(path), data, { createParents: true });
  }
}
