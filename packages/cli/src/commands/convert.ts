/**
 * convert command
 *
 * Reads any input supported by the linked Squisq CLI and exports through its
 * canonical format registry. The historical default set remains DOCX, PPTX,
 * PDF, HTML, and DBK; callers may explicitly request any export-capable
 * registry format.
 *
 * Wraps the same logic as squisq-cli's convert command, reusing the
 * underlying squisq libraries directly.
 */

import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, basename, extname, join, resolve } from 'node:path';
import { Command } from 'commander';
import type { MarkdownDocument } from '@bendyline/squisq/markdown';
import type { ContentContainer } from '@bendyline/squisq/storage';
import type { Block, Doc } from '@bendyline/squisq/schemas';
import type { ConvertSource, FormatId, FormatRegistry } from '@bendyline/squisq-cli/api';
import {
  diagramsLeftAsSource,
  documentThemeId,
  exporterThemeId,
  type ExportDiagram,
} from '@bendyline/docblocks-engine/export';
import { positiveLimit } from '../internal/limits.js';
import { isLinkUnsupportedError } from '../internal/link-support.js';
import { isNodeErrorCode } from '../internal/node-error.js';
import { throwIfAborted as throwIfSignalAborted } from '../internal/cancellation.js';
import { assertKnownThemeId } from '../internal/theme.js';
import { createWorkspaceThemeFallback, findWorkspaceRoot } from '../internal/workspace-settings.js';
import {
  assertKnownDashboardLayout,
  hasDashboardImageInput,
  resolveDashboardImageOptions,
  type DashboardImageOptions,
} from '../internal/dashboard-image.js';

const DEFAULT_FORMATS = ['docx', 'pptx', 'pdf', 'html', 'dbk'] as const;

/**
 * The registry's Dashboard image target. Excluded from {@link DEFAULT_FORMATS}
 * because it renders through headless Chromium, the same reason `mp4`/`gif`
 * stay opt-in.
 */
const DASHBOARD_IMAGE_FORMAT = 'png';

export interface ConvertOptions {
  outputDir?: string;
  formats?: string;
  theme?: string;
  transform?: string;
  /**
   * Replace existing destination files. Off by default: the run is refused
   * before any conversion work when a destination already exists.
   */
  allowOverwrite?: boolean;
  /** Named dashboard-image resolution preset for the `png` target. */
  imageResolution?: string;
  /** Custom dashboard-image width; requires `imageHeight`. */
  imageWidth?: string | number;
  /** Custom dashboard-image height; requires `imageWidth`. */
  imageHeight?: string | number;
  /** Dashboard layout id, or `auto` to pick by block count. */
  imageLayout?: string;
  /** Dashboard cell style variant (`basic`, `card`, `panel`, `accent`). */
  imageStyle?: string;
  /** Render the dashboard's document-title band. */
  imageTitle?: boolean;
  /** Cancel reading, transformation, conversion, or publication at a bounded boundary. */
  signal?: AbortSignal;
  /** Programmatic registry override; the CLI defaults to the linked Squisq registry. */
  registry?: FormatRegistry;
  /** Programmatic aggregate input budget; CLI callers use the safe default. */
  maxInputBytes?: number;
  /** Programmatic input-tree budget; CLI callers use the safe default. */
  maxInputEntries?: number;
  /** Programmatic per-output budget; CLI callers use the safe default. */
  maxOutputBytes?: number;
  /** Programmatic aggregate output budget; CLI callers use the safe default. */
  maxTotalOutputBytes?: number;
}

export interface ConvertResult {
  outputFiles: {
    path: string;
    format: string;
    size: number;
    mimeType: string;
    suggestedFilename: string;
    warnings: string[];
  }[];
}

const DEFAULT_MAX_CONVERT_INPUT_BYTES = 1024 * 1024 * 1024;
const DEFAULT_MAX_CONVERT_INPUT_ENTRIES = 20_000;
const DEFAULT_MAX_CONVERT_OUTPUT_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_CONVERT_TOTAL_OUTPUT_BYTES = 1024 * 1024 * 1024;

export async function runConvert(inputPath: string, opts: ConvertOptions): Promise<ConvertResult> {
  throwIfAborted(opts.signal);
  const resolvedInput = resolve(inputPath);
  const outputDir = opts.outputDir ? resolve(opts.outputDir) : dirname(resolvedInput);
  const inputBasename = basename(resolvedInput);
  const inputExt = extname(inputBasename);
  const baseName = inputExt ? inputBasename.slice(0, -inputExt.length) : inputBasename;
  const maxInputBytes = positiveLimit(
    opts.maxInputBytes,
    DEFAULT_MAX_CONVERT_INPUT_BYTES,
    'conversion input byte',
  );
  const maxInputEntries = positiveLimit(
    opts.maxInputEntries,
    DEFAULT_MAX_CONVERT_INPUT_ENTRIES,
    'conversion input entry',
  );
  const maxOutputBytes = positiveLimit(
    opts.maxOutputBytes,
    DEFAULT_MAX_CONVERT_OUTPUT_BYTES,
    'conversion output byte',
  );
  const maxTotalOutputBytes = positiveLimit(
    opts.maxTotalOutputBytes,
    DEFAULT_MAX_CONVERT_TOTAL_OUTPUT_BYTES,
    'conversion aggregate output byte',
  );

  await assertInputWithinBudget(resolvedInput, maxInputBytes, maxInputEntries, opts.signal);

  const squisq = await import('@bendyline/squisq-cli/api');
  throwIfAborted(opts.signal);
  const registry = opts.registry ?? squisq.createCliRegistry();
  const exportableIds = registry
    .list()
    .filter((definition) => definition.exportDoc !== undefined)
    .map((definition) => definition.id);
  const exportable = new Set<FormatId>(exportableIds);
  const registryHint = 'Choose a format reported by the linked Squisq CLI registry.';
  // An explicit `--formats` list is a precise instruction, so every entry in it
  // must be honored exactly. The built-in default set is DocBlocks' own choice
  // rather than the caller's, so a registry that no longer exports one of those
  // IDs degrades to a warning instead of failing an unqualified `convert`.
  const requestedList = opts.formats;
  const explicitFormats = requestedList !== undefined;
  const requested = explicitFormats
    ? requestedList
        .split(',')
        .map((format) => format.trim().toLowerCase())
        .filter(Boolean)
    : [...DEFAULT_FORMATS];

  if (explicitFormats) {
    // Matches the MCP conversion service, which refuses duplicate targets. A
    // repeated format would otherwise convert and publish the same destination
    // twice, and the second write would trip the overwrite refusal anyway.
    const duplicate = firstDuplicate(requested);
    if (duplicate) {
      throw new squisq.ConversionError(
        'unknown-format',
        `Duplicate conversion target: ${duplicate}. List each requested format once.`,
        { format: duplicate, hint: registryHint },
      );
    }
  }

  const unknown = requested.filter((format) => !exportable.has(format));
  if (unknown.length > 0 && explicitFormats) {
    // Exiting 0 after skipping a requested format lets a typo in CI produce no
    // output under a success status. Refuse the run instead, before converting
    // anything, so `convert` keeps its all-or-nothing contract.
    throw new squisq.ConversionError(
      'unknown-format',
      `Unknown or non-exportable format${unknown.length === 1 ? '' : 's'} "${unknown.join(', ')}". Valid: ${exportableIds.join(', ')}`,
      { format: unknown[0], hint: registryHint },
    );
  }
  if (unknown.length > 0) {
    console.warn(
      `Unknown or non-exportable default format${unknown.length === 1 ? '' : 's'} "${unknown.join(', ')}" — skipping. Valid: ${exportableIds.join(', ')}`,
    );
  }

  const formats = requested.filter((format): format is FormatId => exportable.has(format));
  if (formats.length === 0) {
    throw new squisq.ConversionError(
      'unknown-format',
      `No valid formats specified. Valid: ${exportableIds.join(', ')}`,
      { format: requested[0], hint: registryHint },
    );
  }

  // Dashboard image controls. Validated before anything is read or rendered
  // so a bad preset, dimension, or style never reaches headless Chromium.
  const dashboardImageInput = {
    resolution: opts.imageResolution,
    width: opts.imageWidth,
    height: opts.imageHeight,
    layout: opts.imageLayout,
    style: opts.imageStyle,
    title: opts.imageTitle,
  };
  const wantsDashboardImage = formats.includes(DASHBOARD_IMAGE_FORMAT as FormatId);
  if (hasDashboardImageInput(dashboardImageInput) && !wantsDashboardImage) {
    // Silently ignoring these would produce a default-sized image, or no
    // image at all, under a success status.
    throw new squisq.ConversionError(
      'unknown-format',
      `The --image-* options only apply to the "${DASHBOARD_IMAGE_FORMAT}" target. Add it to --formats.`,
      { format: DASHBOARD_IMAGE_FORMAT, hint: registryHint },
    );
  }
  const dashboardImageOptions: DashboardImageOptions | undefined = wantsDashboardImage
    ? await resolveDashboardImageOptions(dashboardImageInput)
    : undefined;
  throwIfAborted(opts.signal);

  // Validate transform
  if (opts.transform) {
    const { getTransformStyleIds } = await import('@bendyline/squisq/transform');
    throwIfAborted(opts.signal);
    const styles = getTransformStyleIds();
    if (!styles.includes(opts.transform)) {
      throw new Error(
        `Unknown transform style "${opts.transform}". Available: ${styles.join(', ')}`,
      );
    }
  }

  // Last cheap gate before reading, transforming, and converting. Every
  // destination name is derivable up front, so a conflicting run is refused
  // whole rather than part-way through — no format is converted and no file is
  // touched unless every destination is clear.
  const allowOverwrite = opts.allowOverwrite === true;
  if (!allowOverwrite) {
    await assertOutputsAvailable(
      formats.map((format) => plannedOutputPath(outputDir, baseName, format, registry)),
      opts.signal,
    );
  }

  console.error(`Reading: ${resolvedInput}`);
  const result = await squisq.readInput(resolvedInput, { signal: opts.signal });
  throwIfAborted(opts.signal);
  const { container } = result;
  await assertKnownThemeId(
    opts.theme,
    result.doc.customThemes?.map((theme) => theme.id),
  );
  // Deferred until the document is in hand: a document may declare its own
  // dashboard layouts in frontmatter alongside the built-ins.
  await assertKnownDashboardLayout(dashboardImageOptions?.layout, result.doc);
  throwIfAborted(opts.signal);

  // The theme rule the app's Export dialog, `build` and `serve` follow
  // (@bendyline/docblocks-engine/export): --theme wins; otherwise the
  // document's own theme; otherwise its workspace's default theme.
  const themeId =
    opts.theme ??
    (await workspaceThemeFor(
      resolvedInput,
      result.markdownDoc ? documentThemeId(result.markdownDoc) : result.doc.themeId,
    ));
  if (themeId && !opts.theme) console.error(`  Theme: ${themeId} (workspace default)`);
  throwIfAborted(opts.signal);

  // Keep DocBlocks' source-preserving Markdown transform projection for
  // authored Markdown. JSON Doc inputs have no Markdown source to protect, so
  // they use the registry's native transform path below.
  let exportMarkdownDoc = result.markdownDoc;
  if (opts.transform && exportMarkdownDoc) {
    exportMarkdownDoc = await applyTransformToMarkdown(
      exportMarkdownDoc,
      container,
      opts.transform,
      themeId,
    );
    throwIfAborted(opts.signal);
    console.error(`  Applied transform: ${opts.transform}`);
  }

  const source: ConvertSource = exportMarkdownDoc
    ? { kind: 'markdown', markdown: exportMarkdownDoc, container, baseName }
    : { kind: 'doc', doc: result.doc, container, baseName };
  const preparedOutputs: PreparedConversionOutput[] = [];
  const outputPathKeys = new Set<string>();
  let totalOutputBytes = 0;

  for (const format of formats) {
    throwIfAborted(opts.signal);
    const conversion = await squisq.convert(source, format, {
      signal: opts.signal,
      registry,
      title: baseName,
      themeId,
      ...(!exportMarkdownDoc && opts.transform ? { transformStyle: opts.transform } : {}),
      ...(format === DASHBOARD_IMAGE_FORMAT && dashboardImageOptions
        ? { formatOptions: { [DASHBOARD_IMAGE_FORMAT]: dashboardImageOptions } }
        : {}),
    });
    throwIfAborted(opts.signal);
    if (conversion.bytes.byteLength > maxOutputBytes) {
      throw new Error(`${format} output exceeds the ${maxOutputBytes}-byte conversion limit.`);
    }
    totalOutputBytes += conversion.bytes.byteLength;
    if (totalOutputBytes > maxTotalOutputBytes) {
      throw new Error(`Conversion outputs exceed the ${maxTotalOutputBytes}-byte aggregate limit.`);
    }
    const suggestedFilename = basename(conversion.suggestedFilename);
    const outPath = join(outputDir, suggestedFilename);
    const outputPathKey = process.platform === 'win32' ? outPath.toLowerCase() : outPath;
    if (outputPathKeys.has(outputPathKey)) {
      throw new Error(`Multiple conversion targets resolve to the same output: ${outPath}`);
    }
    outputPathKeys.add(outputPathKey);
    preparedOutputs.push({
      path: outPath,
      format,
      bytes: conversion.bytes,
      size: conversion.bytes.byteLength,
      mimeType: conversion.mimeType,
      suggestedFilename: conversion.suggestedFilename,
      warnings: [
        ...conversion.warnings,
        ...diagramWarning(exportMarkdownDoc ? diagramsLeftAsSource(exportMarkdownDoc, format) : []),
      ],
    });
  }

  await publishConversionBatch(preparedOutputs, outputDir, allowOverwrite, opts.signal);

  const outputFiles: ConvertResult['outputFiles'] = preparedOutputs.map(
    ({ bytes: _bytes, ...output }) => output,
  );
  for (const output of outputFiles) {
    for (const warning of output.warnings) {
      console.error(`  Warning [${output.format}]: ${warning}`);
    }
    console.error(`  ✓ ${output.path}`);
  }
  console.error('Done.');
  return { outputFiles };
}

/**
 * The workspace default theme for a document that names none of its own:
 * `documents.defaultTheme` in the nearest `.docblocks/workspace.json` above
 * the input. Undefined outside a workspace or when the document has a theme.
 */
async function workspaceThemeFor(
  inputPath: string,
  documentTheme: string | undefined,
): Promise<string | undefined> {
  if (documentTheme) return undefined;
  const root = await findWorkspaceRoot(inputPath);
  if (!root) return undefined;
  const fallback = await createWorkspaceThemeFallback(root, (message) =>
    console.error(`  Warning: ${message}`),
  );
  return exporterThemeId({
    documentThemeId: documentTheme,
    workspaceThemeId: await fallback.resolve(),
  });
}

const DIAGRAM_KIND_NAMES: Readonly<Record<string, string>> = {
  mermaid: 'Mermaid',
  diagram: 'ASCII diagram',
  timeline: 'timeline',
  tree: 'file tree',
  container: 'drawing or layout',
  svg: 'SVG',
  chart: 'chart',
};

/**
 * What a target loses to the command line having no diagram renderer: the
 * app draws these as pictures for the same format, so say so rather than
 * writing a different file in silence.
 */
function diagramWarning(diagrams: readonly ExportDiagram[]): string[] {
  if (diagrams.length === 0) return [];
  const kinds = [
    ...new Set(diagrams.map((diagram) => DIAGRAM_KIND_NAMES[diagram.kind] ?? diagram.kind)),
  ];
  const count = diagrams.length === 1 ? 'One diagram' : `${diagrams.length} diagrams`;
  return [
    `${count} (${kinds.join(', ')}) exported as source text: the command line cannot draw diagrams. Export from the DocBlocks app to get pictures.`,
  ];
}

type PreparedConversionOutput = ConvertResult['outputFiles'][number] & {
  readonly bytes: Uint8Array;
};

async function assertInputWithinBudget(
  inputPath: string,
  maxBytes: number,
  maxEntries: number,
  signal?: AbortSignal,
): Promise<void> {
  let rootInfo: Awaited<ReturnType<typeof stat>>;
  try {
    rootInfo = await stat(inputPath);
  } catch (error: unknown) {
    if (isNodeErrorCode(error, ['ENOENT', 'ENOTDIR'])) {
      throw new Error(`Conversion input not found: ${inputPath}`);
    }
    throw error;
  }
  if (rootInfo.isFile()) {
    if (rootInfo.size > maxBytes) {
      throw new Error(`Conversion input exceeds the ${maxBytes}-byte limit.`);
    }
    return;
  }
  if (!rootInfo.isDirectory()) throw new Error(`Unsupported conversion input: ${inputPath}`);

  const pending = [inputPath];
  const visitedDirectories = new Set<string>();
  let entryCount = 0;
  let totalBytes = 0;
  while (pending.length > 0) {
    throwIfAborted(signal);
    const directory = pending.pop()!;
    const physicalDirectory = await realpath(directory);
    if (visitedDirectories.has(physicalDirectory)) continue;
    visitedDirectories.add(physicalDirectory);
    const entries = await opendir(directory);
    for await (const entry of entries) {
      throwIfAborted(signal);
      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new Error(`Conversion input exceeds the ${maxEntries}-entry limit.`);
      }
      const entryPath = join(directory, entry.name);
      const info = await stat(entryPath);
      if (info.isDirectory()) pending.push(entryPath);
      else if (info.isFile()) {
        totalBytes += info.size;
        if (totalBytes > maxBytes) {
          throw new Error(`Conversion input exceeds the ${maxBytes}-byte limit.`);
        }
      }
    }
  }
}

/**
 * Reproduce the linked registry's destination naming without converting.
 *
 * Squisq's `convert()` derives `suggestedFilename` as
 * `<baseName>.<first extension>`, so the same inputs yield the same name here.
 * Publication re-checks the real name, so a registry that ever diverged from
 * this derivation still cannot silently clobber a file.
 */
function plannedOutputPath(
  outputDir: string,
  baseName: string,
  format: FormatId,
  registry: FormatRegistry,
): string {
  const extension = registry.get(format)?.extensions[0]?.replace(/^\.+/u, '') ?? format;
  return join(outputDir, `${baseName}.${extension}`);
}

async function assertOutputsAvailable(
  outputPaths: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const conflicts: string[] = [];
  for (const outputPath of outputPaths) {
    throwIfAborted(signal);
    if (await lstatIfPresent(outputPath)) conflicts.push(outputPath);
  }
  throwIfAborted(signal);
  if (conflicts.length > 0) throw new Error(overwriteConflictMessage(conflicts));
}

function overwriteConflictMessage(conflicts: readonly string[]): string {
  const noun = conflicts.length === 1 ? 'file' : 'files';
  const pronoun = conflicts.length === 1 ? 'it' : 'them';
  return [
    `Refusing to overwrite ${conflicts.length} existing ${noun}:`,
    ...conflicts.map((conflict) => `  ${conflict}`),
    `Pass --allow-overwrite to replace ${pronoun}, or use --output-dir to write elsewhere.`,
  ].join('\n');
}

interface StagedConversionOutput {
  readonly outputPath: string;
  readonly stagedPath: string;
  readonly bytes: Uint8Array;
}

interface ConversionCommitState {
  readonly outputPath: string;
  backupPath: string | null;
  published: boolean;
}

export interface ConversionPublicationInput {
  readonly path: string;
  readonly bytes: Uint8Array;
}

class ConversionRollbackError extends Error {
  public readonly publicationError: unknown;
  public readonly rollbackErrors: readonly unknown[];

  public constructor(message: string, publicationError: unknown, rollbackErrors: unknown[]) {
    super(message);
    this.name = 'ConversionRollbackError';
    this.publicationError = publicationError;
    this.rollbackErrors = rollbackErrors;
  }
}

/**
 * Stage and publish a complete conversion batch on one filesystem.
 *
 * No destination is touched until every converter succeeds and every bounded
 * result has been durably staged. Replacement moves each old destination into
 * the private staging directory before publishing; a later failure restores
 * those backups and removes outputs created by this operation.
 */
/** @internal Exported only for deterministic transaction fault tests. */
export async function publishConversionBatch(
  outputs: readonly ConversionPublicationInput[],
  outputDir: string,
  allowOverwrite: boolean,
  signal?: AbortSignal,
  afterPublishForTest?: (publishedCount: number) => void | Promise<void>,
): Promise<void> {
  await mkdir(outputDir, { recursive: true });
  const stagingDirectory = await mkdtemp(join(outputDir, '.docblocks-convert-'));
  let preserveRecoveryDirectory = false;
  try {
    const stagedOutputs: StagedConversionOutput[] = [];
    for (let index = 0; index < outputs.length; index += 1) {
      throwIfAborted(signal);
      const output = outputs[index];
      if (!output) continue;
      const stagedPath = join(stagingDirectory, `${index}-${randomUUID()}.stage`);
      await writePrivateFile(stagedPath, output.bytes);
      stagedOutputs.push({ outputPath: output.path, stagedPath, bytes: output.bytes });
    }

    if (!allowOverwrite) {
      await assertOutputsAvailable(
        stagedOutputs.map((output) => output.outputPath),
        signal,
      );
    } else {
      await assertReplaceableOutputs(stagedOutputs.map((output) => output.outputPath));
    }

    const committed: ConversionCommitState[] = [];
    try {
      for (let index = 0; index < stagedOutputs.length; index += 1) {
        throwIfAborted(signal);
        const output = stagedOutputs[index];
        if (!output) continue;
        const state: ConversionCommitState = {
          outputPath: output.outputPath,
          backupPath: null,
          published: false,
        };
        committed.push(state);

        if (allowOverwrite) {
          const existing = await lstatIfPresent(output.outputPath);
          if (existing && !existing.isFile() && !existing.isSymbolicLink()) {
            throw new Error(`Refusing to replace a non-file destination: ${output.outputPath}`);
          }
          if (existing) {
            state.backupPath = join(stagingDirectory, `${index}-${randomUUID()}.backup`);
            await rename(output.outputPath, state.backupPath);
          }
          await rename(output.stagedPath, output.outputPath);
        } else {
          await publishStagedFileNoReplace(output);
        }
        state.published = true;
        await afterPublishForTest?.(committed.length);
      }
    } catch (error: unknown) {
      const rollbackErrors = await rollbackConversionBatch(committed);
      if (rollbackErrors.length > 0) {
        preserveRecoveryDirectory = true;
        throw new ConversionRollbackError(
          `Conversion publication failed and automatic rollback was incomplete. Recovery files remain in ${stagingDirectory}.`,
          error,
          rollbackErrors,
        );
      }
      throw error;
    }
  } finally {
    if (!preserveRecoveryDirectory) {
      await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function writePrivateFile(path: string, bytes: Uint8Array): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function publishStagedFileNoReplace(output: StagedConversionOutput): Promise<void> {
  try {
    await link(output.stagedPath, output.outputPath);
    return;
  } catch (error: unknown) {
    if (isNodeErrorCode(error, 'EEXIST')) {
      throw new Error(overwriteConflictMessage([output.outputPath]));
    }
    if (!isLinkUnsupportedError(error)) throw error;
  }

  let published: Awaited<ReturnType<typeof open>>;
  try {
    published = await open(output.outputPath, 'wx', 0o600);
  } catch (error: unknown) {
    if (isNodeErrorCode(error, 'EEXIST')) {
      throw new Error(overwriteConflictMessage([output.outputPath]));
    }
    throw error;
  }
  try {
    await published.writeFile(output.bytes);
    await published.sync();
    await published.close();
  } catch (error: unknown) {
    await published.close().catch(() => undefined);
    await rm(output.outputPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function rollbackConversionBatch(
  committed: readonly ConversionCommitState[],
): Promise<unknown[]> {
  const rollbackErrors: unknown[] = [];
  for (let index = committed.length - 1; index >= 0; index -= 1) {
    const state = committed[index];
    if (!state) continue;
    try {
      if (state.published) await rm(state.outputPath, { force: true });
      if (state.backupPath) await rename(state.backupPath, state.outputPath);
    } catch (error: unknown) {
      rollbackErrors.push(error);
    }
  }
  return rollbackErrors;
}

async function assertReplaceableOutputs(outputPaths: readonly string[]): Promise<void> {
  for (const outputPath of outputPaths) {
    const existing = await lstatIfPresent(outputPath);
    if (existing && !existing.isFile() && !existing.isSymbolicLink()) {
      throw new Error(`Refusing to replace a non-file destination: ${outputPath}`);
    }
  }
}

async function lstatIfPresent(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch (error: unknown) {
    if (isNodeErrorCode(error, ['ENOENT', 'ENOTDIR'])) return null;
    throw error;
  }
}

function firstDuplicate(values: readonly string[]): string | undefined {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return undefined;
}

function throwIfAborted(signal?: AbortSignal): void {
  throwIfSignalAborted(signal, 'Document conversion was cancelled');
}

/**
 * Apply a transform style to a MarkdownDocument.
 */
export async function applyTransformToMarkdown(
  markdownDoc: MarkdownDocument,
  container: ContentContainer,
  transformStyle: string,
  themeId?: string,
): Promise<MarkdownDocument> {
  const { markdownToDoc, docToMarkdown } = await import('@bendyline/squisq/doc');
  const { readFrontmatterThemeId } = await import('@bendyline/squisq/markdown');
  const { applyTransform, extractDocImages } = await import('@bendyline/squisq/transform');

  const doc = markdownToDoc(markdownDoc);
  const images = extractDocImages(doc.blocks);
  const effectiveTheme = themeId ?? readFrontmatterThemeId(markdownDoc.frontmatter);
  const result = applyTransform(doc, transformStyle, { themeId: effectiveTheme, images });
  const projected = projectTransformOntoMarkdownSource(doc, result.doc);
  const transformedMarkdown = docToMarkdown(projected);
  const resolvedTheme = effectiveTheme ?? result.doc.themeId ?? doc.themeId;
  if (!resolvedTheme) return transformedMarkdown;
  return {
    ...transformedMarkdown,
    frontmatter: {
      ...(transformedMarkdown.frontmatter ?? {}),
      'squisq-theme': resolvedTheme,
    },
  };
}

/**
 * Squisq transforms produce a presentation Doc whose generated highlight
 * blocks intentionally replace source blocks. Those generated blocks do not
 * carry Markdown authoring nodes, so serializing the transformed Doc directly
 * can drop complete sections. Project each selected visual template back onto
 * its source block instead: the style remains material while the authored
 * headings, body content, media references, and hierarchy stay intact.
 */
function projectTransformOntoMarkdownSource(source: Doc, transformed: Doc): Doc {
  const candidatesBySource = new Map<string, Block[]>();
  const timedSourceBlocks = collectTransformSourceBlocks(source.blocks).sort(
    (left, right) => left.startTime - right.startTime,
  );

  const collectCandidates = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      const provenance = block as Block & {
        sourceBlockId?: string;
        sourceStartTime?: number;
      };
      const sourceBlockId =
        provenance.sourceBlockId ??
        findSourceBlockAtTime(timedSourceBlocks, provenance.sourceStartTime)?.id;
      if (sourceBlockId && block.template) {
        const candidates = candidatesBySource.get(sourceBlockId) ?? [];
        candidates.push(block);
        candidatesBySource.set(sourceBlockId, candidates);
      }
      if (block.children) collectCandidates(block.children);
    }
  };
  collectCandidates(transformed.blocks);

  const projectBlock = (block: Block): Block => {
    const children = block.children?.map(projectBlock);
    const visual = selectVisualCandidate(candidatesBySource.get(block.id));
    if (!visual || !block.sourceHeading) {
      return { ...block, ...(children ? { children } : {}) };
    }

    const { autoTemplate: _autoTemplate, ...sourceBlock } = block;
    void _autoTemplate;
    const templateOverrides = {
      ...visual.overrides,
      ...(block.sourceHeading.templateAnnotation?.params ?? {}),
      ...(block.templateOverrides ?? {}),
    };
    const sourceHeading = {
      ...block.sourceHeading,
      templateAnnotation: {
        ...(block.sourceHeading.templateAnnotation ?? {}),
        template: visual.block.template,
        ...(Object.keys(templateOverrides).length > 0 ? { params: templateOverrides } : {}),
      },
    };

    return {
      ...sourceBlock,
      ...(children ? { children } : {}),
      template: visual.block.template,
      templateOverrides,
      sourceHeading,
      ...(block.transition || visual.block.transition
        ? { transition: block.transition ?? visual.block.transition }
        : {}),
    };
  };

  return {
    ...source,
    blocks: source.blocks.map(projectBlock),
    themeId: transformed.themeId ?? source.themeId,
  };
}

function collectTransformSourceBlocks(blocks: readonly Block[]): Block[] {
  const sourceBlocks: Block[] = [];
  for (const block of blocks) {
    if (block.children && block.children.length > 0) {
      if (!block.contents || block.contents.length === 0) sourceBlocks.push(block);
      sourceBlocks.push(...collectTransformSourceBlocks(block.children));
    } else {
      sourceBlocks.push(block);
    }
  }
  return sourceBlocks;
}

function findSourceBlockAtTime(
  sourceBlocks: readonly Block[],
  sourceStartTime: number | undefined,
): Block | undefined {
  if (sourceStartTime === undefined) return undefined;
  let match: Block | undefined;
  for (const block of sourceBlocks) {
    if (block.startTime > sourceStartTime) break;
    match = block;
  }
  return match;
}

interface ProjectedVisual {
  block: Block;
  overrides: Record<string, string>;
}

function selectVisualCandidate(
  candidates: readonly Block[] | undefined,
): ProjectedVisual | undefined {
  if (!candidates || candidates.length === 0) return undefined;
  for (const candidate of candidates) {
    if (
      candidate.id.startsWith('transform-header-') ||
      candidate.id.startsWith('transform-img-') ||
      candidate.template === 'sectionHeader'
    ) {
      continue;
    }
    const overrides = serializeVisualInputs(candidate);
    if (overrides) return { block: candidate, overrides };
  }
  return undefined;
}

function serializeVisualInputs(block: Block): Record<string, string> | undefined {
  const input = block as unknown as Record<string, unknown>;
  switch (block.template) {
    case 'title':
      return serializeStringInputs(input, ['title'], ['subtitle', 'backgroundColor']);
    case 'statHighlight':
      return serializeStringInputs(input, ['stat', 'description'], ['detail', 'colorScheme']);
    case 'quote':
      return serializeStringInputs(input, ['quote'], ['attribution']);
    case 'fullBleedQuote':
      return serializeStringInputs(input, ['text'], ['colorScheme']);
    case 'factCard':
      return serializeStringInputs(input, ['fact', 'explanation'], ['source']);
    case 'definitionCard':
      return serializeStringInputs(input, ['term', 'definition'], ['origin', 'colorScheme']);
    case 'dateEvent':
      return serializeStringInputs(input, ['date', 'description'], ['footer', 'mood']);
    case 'twoColumn': {
      const left = serializeLabeledPair(input.left);
      const right = serializeLabeledPair(input.right);
      if (!left || !right) return undefined;
      return {
        left,
        right,
        ...(serializeStringInputs(input, [], ['header', 'leftColor', 'rightColor']) ?? {}),
      };
    }
    default:
      // Some template inputs (lists, images, tables, and custom templates)
      // are structured and cannot be represented losslessly in one inline
      // annotation. Keep their source Markdown unchanged instead of emitting
      // a visually empty or corrupt template block.
      return undefined;
  }
}

function serializeStringInputs(
  input: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): Record<string, string> | undefined {
  const serialized: Record<string, string> = {};
  for (const key of required) {
    const value = input[key];
    if (typeof value !== 'string') return undefined;
    serialized[key] = value;
  }
  for (const key of optional) {
    const value = input[key];
    if (typeof value === 'string') serialized[key] = value;
  }
  return serialized;
}

function serializeLabeledPair(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const pair = value as Record<string, unknown>;
  if (typeof pair.label !== 'string') return undefined;
  return typeof pair.sublabel === 'string' && pair.sublabel
    ? `${pair.label}|${pair.sublabel}`
    : pair.label;
}

export const convertCommand = new Command('convert')
  .description('Convert a document through the linked Squisq format registry')
  .argument('<input>', 'Path to a supported document, .zip/.dbk container, or folder')
  .option('-o, --output-dir <dir>', 'Output directory (default: same as input)')
  .option(
    '-f, --formats <list>',
    `Comma-separated linked Squisq export formats (default: ${DEFAULT_FORMATS.join(', ')})`,
  )
  .option('-t, --theme <id>', 'Squisq theme ID to apply (e.g., documentary, cinematic, bold)')
  .option(
    '--transform <style>',
    'Transform style to apply before export (e.g., documentary, magazine, minimal)',
  )
  .option(
    '--image-resolution <preset>',
    'Dashboard image size preset for the png target (hd, fhd, 4k, square, square-2k, portrait, portrait-4k, standard)',
  )
  .option('--image-width <pixels>', 'Custom dashboard image width (requires --image-height)')
  .option('--image-height <pixels>', 'Custom dashboard image height (requires --image-width)')
  .option(
    '--image-layout <id>',
    'Dashboard layout id, or "auto" to pick by block count (default: the document\'s own setting)',
  )
  .option(
    '--image-style <variant>',
    "Dashboard cell style: basic, card, panel, accent (default: the document's own setting)",
  )
  .option('--image-title', 'Include the dashboard document-title band')
  .option('--no-image-title', 'Hide the dashboard document-title band')
  .option('--allow-overwrite', 'replace existing output files instead of refusing the run')
  .action(async (inputPath: string, opts: ConvertOptions) => {
    try {
      await runConvert(inputPath, opts);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Error: ${message}`);
      if (isConversionErrorMetadata(err)) {
        console.error(`  Code: ${err.code}${err.format ? ` (${err.format})` : ''}`);
        if (err.hint) console.error(`  Hint: ${err.hint}`);
      }
      process.exitCode = 1;
    }
  });

function isConversionErrorMetadata(
  error: unknown,
): error is Error & { code: string; format?: string; hint?: string } {
  if (!(error instanceof Error)) return false;
  const candidate = error as Error & { code?: unknown; format?: unknown; hint?: unknown };
  if (typeof candidate.code !== 'string') return false;
  if (candidate.format !== undefined && typeof candidate.format !== 'string') {
    return false;
  }
  return candidate.hint === undefined || typeof candidate.hint === 'string';
}
