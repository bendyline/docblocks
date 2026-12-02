/**
 * import-files — the drag-and-drop import pipeline.
 *
 * Extracted from `DocBlocksShell` so the collision and failure behaviour is
 * testable without standing up the whole shell.
 *
 * Two rules this module exists to enforce:
 *
 *  1. **An import never destroys an existing document.** Dropping `report.docx`
 *     into a workspace that already holds `report.md` used to overwrite it
 *     outright -- no prompt, no undo. Every write here goes through
 *     `mode: 'create'`, and a collision moves the import aside to
 *     `report (2).md` instead of asking. A drop is a bulk, low-ceremony
 *     gesture: N modal confirmations would be worse than the disease, and the
 *     OS file managers and every browser's download flow already train users
 *     to expect the numbered-suffix behaviour. Nothing is lost either way, and
 *     an unwanted extra file is one delete away -- an overwritten document is
 *     gone for good.
 *  2. **Accepted files keep their bytes and names.** Rendered document formats
 *     become outside-in documents, DBK bundles keep their document-aware
 *     handling, and ordinary text/source/image files are copied byte-for-byte.
 *  3. **A failed or unsupported import is reported.** Failures used to be `console.error`-only,
 *     so a bad drop looked identical to no drop at all. Each file is isolated:
 *     one failure never aborts the rest of the batch, and the caller receives
 *     everything it needs to tell the user what happened.
 */

import type {
  FileSystemProvider,
  FileSystemVersion,
  WorkspacePath,
} from '@bendyline/docblocks/filesystem';
import {
  FsError,
  getFileSystemProviderV2,
  parseWorkspacePath,
  workspacePathDirname,
} from '@bendyline/docblocks/filesystem';
import { decodeDbkWorkspace } from './dbk-import.js';
import {
  importOutsideInDataSidecar,
  importOutsideInDocument,
  isOutsideInDataFormat,
  loadPageTemplateEngine,
  resolveOutsideInLayout,
} from './outside-in-contract.js';
import {
  providerEntryExists,
  removeProviderEntry,
  replaceReservedProviderText,
  writeProviderText,
} from './provider-io.js';
import {
  BUNDLE_IMPORT_EXTENSIONS,
  extensionOfFileName,
  isSupportedImportFile,
  OUTSIDE_IN_IMPORT_EXTENSIONS,
} from './import-file-types.js';

export interface ImportedDocument {
  /** The dropped file's original name, e.g. `report.docx`. */
  source: string;
  /** The user-facing path actually written, e.g. `report (2).docx`. */
  path: string;
  /** True when a name collision moved this import aside. */
  renamed: boolean;
}

export interface ImportFailure {
  source: string;
  message: string;
}

export interface ImportFilesResult {
  imported: ImportedDocument[];
  failed: ImportFailure[];
  /** Dropped files with an extension the importer does not handle. */
  unsupported: string[];
}

/** Bounded so a pathological workspace cannot spin here forever. */
const MAX_NAME_ATTEMPTS = 100;

function withCopySuffix(path: string, n: number): string {
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  if (dot <= slash + 1) return `${path} (${n})`;
  return `${path.slice(0, dot)} (${n})${path.slice(dot)}`;
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof FsError && error.code === 'already-exists';
}

/**
 * Reserve a free path by *writing* an empty file with `mode: 'create'`, walking
 * `name.md` -> `name (2).md` -> ... until one sticks.
 *
 * Claiming rather than probing with `stat` is deliberate: the name has to be
 * final before the converters run (a `.dbk` snapshot and the `_files/` media
 * folder are both keyed off the document path), and `create` is the only check
 * that cannot lose a race with a concurrent import of the same filename.
 */
async function claimAvailablePath(
  desiredPath: string,
  create: (path: string) => Promise<FileSystemVersion | undefined>,
): Promise<{ path: string; renamed: boolean; version: FileSystemVersion | undefined }> {
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = attempt === 1 ? desiredPath : withCopySuffix(desiredPath, attempt);
    try {
      const version = await create(candidate);
      return { path: candidate, renamed: attempt > 1, version };
    } catch (error: unknown) {
      if (!isAlreadyExists(error)) throw error;
    }
  }
  throw new Error(`Too many documents are already named like “${desiredPath}”.`);
}

async function writeProviderBytes(
  provider: FileSystemProvider,
  path: string,
  data: ArrayBuffer | Uint8Array,
  mode: 'create' | 'upsert',
): Promise<void> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (providerV2) {
    await providerV2.writeFile(parseWorkspacePath(path), data, {
      mode,
      createParents: true,
      expectedVersion: mode === 'create' ? null : undefined,
    });
    return;
  }
  if (mode === 'create' && (await providerEntryExists(provider, path))) {
    throw new FsError('already-exists', 'File already exists.', { operation: 'write', path });
  }
  await provider.writeBinary(path, data);
}

async function claimOutsideInTarget(
  provider: FileSystemProvider,
  desiredPath: string,
): Promise<{ path: string; renamed: boolean }> {
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
    const candidate = attempt === 1 ? desiredPath : withCopySuffix(desiredPath, attempt);
    const layout = resolveOutsideInLayout(candidate);
    if (!layout) throw new Error(`Outside-in editing does not support “${desiredPath}”.`);
    // A sidecar without its rendered file may contain recoverable user data.
    // Move the new import aside rather than claiming or deleting that folder.
    if (await providerEntryExists(provider, layout.companionDirectory)) continue;
    try {
      await writeProviderBytes(provider, candidate, new Uint8Array(), 'create');
      return { path: candidate, renamed: attempt > 1 };
    } catch (error: unknown) {
      if (!isAlreadyExists(error)) throw error;
    }
  }
  throw new Error(`Too many documents are already named like “${desiredPath}”.`);
}

/**
 * Every directory under `root` that holding `files` required, deepest first.
 * Writes create parent directories implicitly, so a failed import must find
 * them from the files it wrote.
 */
function directoriesUnder(files: readonly string[], root: string): string[] {
  const directories = new Set<string>();
  for (const file of files) {
    if (!file.startsWith(`${root}/`)) continue;
    for (let dir = file.slice(0, file.lastIndexOf('/')); dir.length >= root.length; ) {
      directories.add(dir);
      const slash = dir.lastIndexOf('/');
      if (slash < 0) break;
      dir = dir.slice(0, slash);
    }
  }
  return [...directories].sort((a, b) => b.split('/').length - a.split('/').length);
}

/**
 * Remove a directory only if it is empty. A failed import's companion folder
 * was free when claimed, but another writer may have used it since.
 */
async function removeIfEmptyDirectory(provider: FileSystemProvider, path: string): Promise<void> {
  const providerV2 = getFileSystemProviderV2(provider);
  if (!providerV2) return;
  await providerV2
    .remove(parseWorkspacePath(path), { recursive: false, missing: 'ignore' })
    .catch(() => undefined);
}

async function importOutsideInFile(
  file: File,
  provider: FileSystemProvider,
  desiredPath: string = file.name,
): Promise<{ path: string; renamed: boolean }> {
  const claim = await claimOutsideInTarget(provider, desiredPath);
  const created: string[] = [claim.path];
  const companionDirectory = resolveOutsideInLayout(claim.path)?.companionDirectory ?? null;
  try {
    const sourceBytes = await file.arrayBuffer();
    const layout = resolveOutsideInLayout(claim.path);
    if (!layout) throw new Error(`Outside-in editing does not support “${claim.path}”.`);
    // The converter gets its own copy. pdf.js transfers the bytes it parses to
    // its worker, which detaches the buffer, and these same bytes are written
    // below as the original document: from the caller's buffer, that write
    // failed with "Cannot perform Construct on a detached ArrayBuffer".
    const conversionBytes = sourceBytes.slice(0);
    const imported = await (isOutsideInDataFormat(layout.format)
      ? importOutsideInDataSidecar({ data: conversionBytes, targetPath: claim.path })
      : importOutsideInDocument({ data: conversionBytes, targetPath: claim.path }));
    for (const entry of await imported.container.listFiles()) {
      if (/\.md$/i.test(entry.path)) continue;
      const data = await imported.container.readFile(entry.path);
      if (!data) continue;
      const destination = `${imported.layout.companionDirectory}/${entry.path.replace(/^\/+/, '')}`;
      await writeProviderBytes(provider, destination, data, 'create');
      created.push(destination);
    }
    await writeProviderText(provider, imported.layout.markdownPath, imported.markdown, 'create');
    created.push(imported.layout.markdownPath);
    await writeProviderBytes(provider, claim.path, sourceBytes, 'upsert');
    return claim;
  } catch (error: unknown) {
    // Remove only entries this import created; never recursively remove an
    // entire companion directory that another writer could now own.
    for (const path of [...created].reverse()) {
      await removeProviderEntry(provider, path).catch(() => undefined);
    }
    // The folders those writes created go too, when nothing else is in them:
    // an empty `<name>_files/` left behind moved the next import of the same
    // name aside to `<name> (2)` for no visible reason.
    if (companionDirectory) {
      for (const directory of directoriesUnder(created, companionDirectory)) {
        await removeIfEmptyDirectory(provider, directory);
      }
    }
    throw error;
  }
}

/**
 * A page template is HTML source other pages are generated through, so it
 * is kept byte-for-byte rather than imported as a page of its own.
 */
async function isPageTemplateFile(file: File, ext: string): Promise<boolean> {
  if (ext !== '.html' && ext !== '.htm') return false;
  const engine = await loadPageTemplateEngine();
  return engine !== null && engine.isHtmlPageTemplate(await file.text());
}

/** Reserve the primary name and keep every bundle write reversible until it is filled. */
async function importBundleFile(
  file: File,
  provider: FileSystemProvider,
  desiredPath: string,
): Promise<{ path: string; renamed: boolean }> {
  const bytes = await file.arrayBuffer();
  const v2 = getFileSystemProviderV2(provider);
  const undo: Array<() => Promise<void>> = [];

  // Try the write first. In an existing folder this avoids statting its
  // entire subtree on a native provider. Only new directories need undoing.
  async function createWithParents<T>(path: WorkspacePath, create: () => Promise<T>): Promise<T> {
    try {
      return await create();
    } catch (error) {
      const parent = workspacePathDirname(path);
      if (!v2 || !parent || !(error instanceof FsError && error.code === 'not-found')) throw error;
      await createWithParents(parent, async () => {
        try {
          await v2.createDirectory(parent, { mode: 'create' });
        } catch (mkdirError) {
          if (isAlreadyExists(mkdirError)) return;
          throw mkdirError;
        }
        undo.push(async () => {
          const current = await v2.stat(parent);
          if (current?.kind === 'directory') {
            await v2.remove(parent, {
              expectedVersion: current.version,
              missing: 'ignore',
              recursive: false,
            });
          }
        });
      });
      return create();
    }
  }

  async function createText(path: string, content: string): Promise<FileSystemVersion | undefined> {
    if (!v2) {
      // Legacy providers create parents implicitly and expose only recursive delete.
      // Leave those directories in place so a concurrent addition cannot be erased.
      await writeProviderText(provider, path, content, 'create');
      undo.push(async () => {
        if ((await provider.readFile(path)) === content) await removeProviderEntry(provider, path);
      });
      return undefined;
    }

    const target = parseWorkspacePath(path);
    const data = new TextEncoder().encode(content);
    const created = await createWithParents(target, () =>
      v2.writeFile(target, data, { mode: 'create', expectedVersion: null }),
    );
    undo.push(async () => {
      await v2.remove(target, { expectedVersion: created.version, missing: 'ignore' });
    });
    return created.version;
  }

  try {
    const claim = await claimAvailablePath(desiredPath, (path) => createText(path, ''));
    const snapshot = await decodeDbkWorkspace(bytes, { targetDocumentPath: claim.path });
    const companions = snapshot.files.filter((entry) => entry.path !== snapshot.targetDocumentPath);
    for (const entry of companions) {
      if (await providerEntryExists(provider, entry.path)) {
        throw new FsError('already-exists', `“${entry.path}” already exists.`, {
          operation: 'write',
          path: entry.path,
        });
      }
    }
    for (const entry of companions) {
      if (entry.kind !== 'text') throw new Error('Expected a Markdown document in the bundle.');
      await createText(entry.path, entry.content);
    }
    await replaceReservedProviderText(
      provider,
      claim.path,
      claim.version,
      snapshot.documentContent,
    );
    return { path: claim.path, renamed: claim.renamed };
  } catch (error) {
    const failedCleanup: string[] = [];
    for (const rollback of undo.reverse()) {
      try {
        await rollback();
      } catch (cleanupError) {
        // A concurrent edit or addition belongs to the other writer.
        if (
          cleanupError instanceof FsError &&
          ['conflict', 'not-empty', 'not-found'].includes(cleanupError.code)
        )
          continue;
        failedCleanup.push(
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        );
      }
    }
    if (failedCleanup.length) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}. Import cleanup failed: ${failedCleanup.join(', ')}`,
      );
    }
    throw error;
  }
}

/**
 * Import each supported dropped file without clobbering an existing entry.
 * Rendered formats become outside-in documents; DBK/ZIP bundles become
 * Markdown; ordinary text/source/image files retain their original bytes.
 * Always resolves: per-file failures are collected, not thrown.
 */
export async function importDroppedFiles(
  files: readonly File[],
  provider: FileSystemProvider,
  /** Folder to import into (workspace path); the workspace root when left out. */
  options: { readonly folder?: string } = {},
): Promise<ImportFilesResult> {
  const result: ImportFilesResult = { imported: [], failed: [], unsupported: [] };
  const folder = (options.folder ?? '').replace(/^\/+|\/+$/g, '');
  const inFolder = (name: string) => (folder ? `${folder}/${name}` : name);

  for (const file of files) {
    const ext = extensionOfFileName(file.name);
    if (!isSupportedImportFile(file)) {
      result.unsupported.push(file.name);
      continue;
    }

    let claimed: string | null = null;
    try {
      if (OUTSIDE_IN_IMPORT_EXTENSIONS.has(ext) && !(await isPageTemplateFile(file, ext))) {
        const imported = await importOutsideInFile(file, provider, inFolder(file.name));
        result.imported.push({ source: file.name, ...imported });
        continue;
      }
      if (BUNDLE_IMPORT_EXTENSIONS.has(ext)) {
        const imported = await importBundleFile(
          file,
          provider,
          inFolder(`${file.name.replace(/\.[^.]+$/, '')}.md`),
        );
        result.imported.push({ source: file.name, ...imported });
        continue;
      }
      const claim = await claimAvailablePath(inFolder(file.name), (path) =>
        writeProviderText(provider, path, '', 'create'),
      );
      claimed = claim.path;
      await writeProviderBytes(provider, claim.path, await file.arrayBuffer(), 'upsert');
      result.imported.push({ source: file.name, path: claim.path, renamed: claim.renamed });
    } catch (error: unknown) {
      // The placeholder only ever exists to hold the name; a conversion that
      // fails afterwards must not leave an empty document behind.
      if (claimed) {
        await removeProviderEntry(provider, claimed).catch(() => undefined);
      }
      result.failed.push({
        source: file.name,
        message: error instanceof Error ? error.message : 'The file could not be imported.',
      });
    }
  }

  return result;
}

/** Human-readable summary of an import, or `null` when there is nothing to say. */
export function summariseImport(
  result: ImportFilesResult,
): { kind: 'success' | 'error'; message: string } | null {
  const { imported, failed, unsupported } = result;

  const rejectedCount = failed.length + unsupported.length;
  if (rejectedCount > 0) {
    const detail =
      failed.length === 1 && unsupported.length === 0
        ? `Could not import ${failed[0].source} — ${failed[0].message}`
        : unsupported.length === 1 && failed.length === 0
          ? `${unsupported[0]} is not a file type DocBlocks can import.`
          : `Could not import ${rejectedCount} of ${rejectedCount + imported.length} files.`;
    return { kind: 'error', message: detail };
  }

  if (imported.length === 0) {
    return null;
  }

  // Renames are the one success worth narrating: the user dropped `report.docx`
  // and got `report (2).docx`, and silence there looks like the import went
  // somewhere unexpected.
  const renamed = imported.filter((entry) => entry.renamed);
  if (renamed.length === 1) {
    return {
      kind: 'success',
      message: `Imported as ${renamed[0].path} — a document with that name or companion folder already exists.`,
    };
  }
  if (renamed.length > 1) {
    return {
      kind: 'success',
      message: `Imported ${imported.length} files. ${renamed.length} were renamed to avoid replacing existing documents.`,
    };
  }
  return null;
}
