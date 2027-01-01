import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

interface BundleSurface {
  name: string;
  htmlPath: string;
  entryDir: string;
  assetsDir: string;
  entryBudgetBytes: number;
  chunkBudgets: readonly BundleChunkBudget[];
  aggregateBudget?: {
    directory: string;
    extensions: readonly string[];
    budgetBytes: number;
  };
  /**
   * Path segments that must not appear anywhere under the surface's dist root.
   * A licensing gate, not a size gate.
   */
  forbiddenAssets?: readonly string[];
}

interface BundleChunkBudget {
  label: string;
  /** The chunk's file-name prefix; with several, the first that names a chunk wins. */
  prefix: string | readonly string[];
  budgetBytes: number;
}

/**
 * The deferred editor chunk is named after a dynamic entry that resolves to
 * Squisq's `EditorShell`. DocBlocks' `LazyEditorShell` re-export named it
 * until Squisq 2.15, whose Header and footer dialog imports `EditorShell`
 * dynamically too; Rollup now serves both imports from one chunk named after
 * Squisq's entry (`EditorShell-<hash>-<hash>.js`). Same boundary, same code:
 * 1,346.2 kB under the old name, 1,352.1 kB under the new (December 2026).
 */
const DEFERRED_EDITOR_PREFIXES = Object.freeze(['LazyEditorShell-', 'EditorShell-']);

/** Substring of either deferred editor chunk name. */
const DEFERRED_EDITOR_NAME = 'EditorShell-';

/**
 * The `@ffmpeg/core` WebAssembly build is GPL-2.0-or-later. No surface
 * distributes it: Apple's App Store terms cannot be reconciled with GPLv2 section 6,
 * and MP4 export runs on WebCodecs plus MIT `mp4-muxer` instead. Publishing it
 * again — by restoring a Vite plugin, or by copying another surface's config —
 * must fail the build rather than reach a store submission.
 *
 * Scoped to `ffmpeg-core` rather than `ffmpeg` on purpose: Squisq still emits
 * an `ffmpeg.class-worker-*.js` chunk from the MIT-licensed `@ffmpeg/ffmpeg`
 * wrapper. That wrapper carries no GPL obligation and is never executed while
 * no host supplies an `ffmpegWasm` config.
 */
const FORBIDDEN_ASSETS = Object.freeze(['ffmpeg-core']);

/**
 * Quick-open and workspace search load on first use. Their shared index and
 * fuzzy matcher live in a separate chunk; these guard the UI chunks against
 * pulling heavier shell code in with them.
 */
const WORKSPACE_DISCOVERY_CHUNKS: readonly BundleChunkBudget[] = Object.freeze([
  { label: 'deferred quick-open', prefix: 'QuickOpenDialog-', budgetBytes: 30_000 },
  { label: 'deferred workspace search', prefix: 'WorkspaceSearchPanel-', budgetBytes: 30_000 },
]);

const surfaces: BundleSurface[] = [
  {
    name: 'mobile',
    htmlPath: 'packages/mobile/dist/index.html',
    entryDir: 'packages/mobile/dist/assets',
    assetsDir: 'packages/mobile/dist/assets',
    forbiddenAssets: FORBIDDEN_ASSETS,
    entryBudgetBytes: 1_000_000,
    chunkBudgets: [
      { label: 'deferred editor', prefix: DEFERRED_EDITOR_PREFIXES, budgetBytes: 2_710_000 },
      { label: 'deferred monaco', prefix: 'monaco-', budgetBytes: 8_000_000 },
      ...WORKSPACE_DISCOVERY_CHUNKS,
    ],
  },
  {
    name: 'site',
    htmlPath: 'packages/site/dist/index.html',
    entryDir: 'packages/site/dist/assets',
    assetsDir: 'packages/site/dist/assets',
    forbiddenAssets: FORBIDDEN_ASSETS,
    // Squisq's renderer graph belongs behind the editor boundary. The shell
    // entry stays small enough to paint workspace chrome immediately.
    entryBudgetBytes: 1_000_000,
    chunkBudgets: [
      // Squisq 2.3's editor update remains isolated to this deferred chunk;
      // the diagram runtimes are still split out separately.
      { label: 'deferred editor', prefix: DEFERRED_EDITOR_PREFIXES, budgetBytes: 2_710_000 },
      { label: 'deferred monaco', prefix: 'monaco-', budgetBytes: 8_000_000 },
      ...WORKSPACE_DISCOVERY_CHUNKS,
    ],
  },
  {
    name: 'desktop renderer',
    htmlPath: 'packages/desktop/dist/renderer/index.html',
    entryDir: 'packages/desktop/dist/renderer/assets',
    assetsDir: 'packages/desktop/dist/renderer/assets',
    forbiddenAssets: FORBIDDEN_ASSETS,
    entryBudgetBytes: 1_000_000,
    chunkBudgets: [
      // Squisq 2.3's editor update remains isolated to this deferred chunk;
      // the diagram runtimes are still split out separately.
      { label: 'deferred editor', prefix: DEFERRED_EDITOR_PREFIXES, budgetBytes: 2_710_000 },
      { label: 'deferred monaco', prefix: 'monaco-', budgetBytes: 8_000_000 },
      // AI features load on demand. These guard against a heavy import
      // (Mermaid, a model client) sliding into them by accident.
      { label: 'deferred AI assistant', prefix: 'AiEditorAssistant-', budgetBytes: 150_000 },
      // The chart planner (`chart-*.ts`, the Charts tab of "Insert diagram…")
      // lives here too: 177,176 bytes measured December 2026, ~13% headroom.
      { label: 'deferred AI diagrams', prefix: 'AiDiagrams-', budgetBytes: 200_000 },
      ...WORKSPACE_DISCOVERY_CHUNKS,
    ],
  },
  {
    name: 'VS Code webview',
    htmlPath: 'packages/vscode/dist/webview/index.html',
    entryDir: 'packages/vscode/dist/webview',
    assetsDir: 'packages/vscode/dist/webview/assets',
    forbiddenAssets: FORBIDDEN_ASSETS,
    // The host handshake must not parse Squisq before it can request the
    // document. Editor, Monaco, and diagram implementations remain deferred.
    entryBudgetBytes: 500_000,
    chunkBudgets: [
      { label: 'deferred editor', prefix: DEFERRED_EDITOR_PREFIXES, budgetBytes: 3_400_000 },
      { label: 'deferred monaco', prefix: 'monaco-', budgetBytes: 8_000_000 },
      {
        label: 'deferred standalone editor source',
        prefix: 'standalone-source',
        // Includes the linked Squisq ZIP/OOXML cooperative-cancellation path;
        // retain the smaller standalone source boundary restored in Squisq 2.2.
        budgetBytes: 2_550_000,
      },
      { label: 'deferred TypeScript worker', prefix: 'ts.worker-', budgetBytes: 12_400_000 },
    ],
    // Catch growth spread over the many Monaco language chunks as well as a
    // regression in any one named boundary. Fonts are excluded because they
    // are separately versioned static assets rather than executable payload.
    aggregateBudget: {
      directory: 'packages/vscode/dist/webview',
      extensions: ['.js', '.css'],
      // Mermaid's diagram families are separate deferred chunks, but the
      // aggregate gate still accounts for their complete shipped footprint.
      // Deliberately loose (~18% over the 42.5 MB measured in October 2026):
      // routine Squisq and shell growth passes; only a major jump fails.
      budgetBytes: 50_000_000,
    },
  },
];

function formatBytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} kB`;
}

function resolveEntryAsset(html: string): string {
  const match = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
  if (!match) {
    throw new Error('Could not find module entry script in index.html');
  }
  return path.basename(match[1]);
}

async function findAssetByPrefix(
  assetsDir: string,
  prefix: string | readonly string[],
): Promise<string | null> {
  const entries = await readdir(assetsDir);
  for (const candidate of typeof prefix === 'string' ? [prefix] : prefix) {
    const asset = entries.find((entry) => entry.startsWith(candidate) && entry.endsWith('.js'));
    if (asset) return asset;
  }
  return null;
}

async function sumFilesWithExtensions(
  directory: string,
  extensions: readonly string[],
): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true });
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return sumFilesWithExtensions(entryPath, extensions);
      }
      if (!entry.isFile() || !extensions.includes(path.extname(entry.name))) {
        return 0;
      }
      return (await stat(entryPath)).size;
    }),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

async function findForbiddenAssets(
  directory: string,
  forbidden: readonly string[],
  root: string = directory,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (forbidden.some((token) => entry.name.includes(token))) {
        return [path.relative(root, entryPath)];
      }
      return entry.isDirectory() ? findForbiddenAssets(entryPath, forbidden, root) : [];
    }),
  );
  return found.flat();
}

async function assertSurface(surface: BundleSurface): Promise<string[]> {
  const html = await readFile(surface.htmlPath, 'utf8');
  const messages: string[] = [];

  for (const deferredName of [
    DEFERRED_EDITOR_NAME,
    'indexeddb-',
    'native-',
    'memory-',
    'electron-',
    'monaco-',
    'standalone-source',
  ]) {
    if (html.includes(deferredName)) {
      throw new Error(`${surface.name}: ${deferredName} is referenced from index.html`);
    }
  }

  const entryAsset = resolveEntryAsset(html);
  const entryPath = path.join(surface.entryDir, entryAsset);
  const entrySize = (await stat(entryPath)).size;
  if (entrySize > surface.entryBudgetBytes) {
    throw new Error(
      `${surface.name}: entry ${entryAsset} is ${formatBytes(entrySize)}, above ${formatBytes(
        surface.entryBudgetBytes,
      )}`,
    );
  }
  messages.push(`${surface.name}: entry ${entryAsset} ${formatBytes(entrySize)}`);

  for (const chunkBudget of surface.chunkBudgets) {
    const asset = await findAssetByPrefix(surface.assetsDir, chunkBudget.prefix);
    if (!asset) {
      throw new Error(`${surface.name}: missing ${chunkBudget.label} chunk`);
    }
    const size = (await stat(path.join(surface.assetsDir, asset))).size;
    if (size > chunkBudget.budgetBytes) {
      throw new Error(
        `${surface.name}: ${asset} is ${formatBytes(size)}, above ${formatBytes(
          chunkBudget.budgetBytes,
        )}`,
      );
    }
    messages.push(`${surface.name}: ${chunkBudget.label} ${asset} ${formatBytes(size)}`);
  }

  const workerSetupAsset = await findAssetByPrefix(surface.assetsDir, 'setupMonacoWorkers-');
  if (!workerSetupAsset) {
    throw new Error(`${surface.name}: missing deferred Monaco worker setup chunk`);
  }
  const workerSetupSource = await readFile(path.join(surface.assetsDir, workerSetupAsset), 'utf8');
  if (workerSetupSource.includes(DEFERRED_EDITOR_NAME)) {
    throw new Error(
      `${surface.name}: ${workerSetupAsset} imports the deferred editor; use the narrow Squisq monaco-workers entry`,
    );
  }
  messages.push(`${surface.name}: isolated Monaco worker setup ${workerSetupAsset}`);

  if (surface.forbiddenAssets && surface.forbiddenAssets.length > 0) {
    const distRoot = path.dirname(surface.htmlPath);
    const present = await findForbiddenAssets(distRoot, surface.forbiddenAssets);
    if (present.length > 0) {
      throw new Error(
        `${surface.name}: forbidden asset(s) present in ${distRoot}: ${present.join(', ')}`,
      );
    }
    messages.push(`${surface.name}: no forbidden assets (${surface.forbiddenAssets.join(', ')})`);
  }

  if (surface.aggregateBudget) {
    const aggregateSize = await sumFilesWithExtensions(
      surface.aggregateBudget.directory,
      surface.aggregateBudget.extensions,
    );
    if (aggregateSize > surface.aggregateBudget.budgetBytes) {
      throw new Error(
        `${surface.name}: aggregate ${surface.aggregateBudget.extensions.join('/')} output is ${formatBytes(
          aggregateSize,
        )}, above ${formatBytes(surface.aggregateBudget.budgetBytes)}`,
      );
    }
    messages.push(
      `${surface.name}: aggregate ${surface.aggregateBudget.extensions.join('/')} ${formatBytes(
        aggregateSize,
      )}`,
    );
  }

  return messages;
}

/**
 * VS Code extension-host bundles. Both carry Squisq's Markdown parser and
 * plain-HTML renderer so workspace catalogs regenerate without a webview
 * open; the VSIX ships no node_modules, so they are bundled. VS Code parses
 * them on activation, so the budget catches a major jump, such as an
 * accidental import of the format runtimes (DOCX, PDF, PPTX). It sits ~20%
 * over the sizes measured in October 2026 so routine growth passes.
 */
const extensionHostBundles = [
  {
    name: 'vscode extension host',
    path: 'packages/vscode/dist/extension.js',
    budgetBytes: 3_600_000,
  },
  {
    name: 'vscode web extension host',
    path: 'packages/vscode/dist/extension.web.js',
    budgetBytes: 3_400_000,
  },
] as const;

async function assertExtensionHostBundle(
  bundle: (typeof extensionHostBundles)[number],
): Promise<string> {
  const size = (await stat(bundle.path)).size;
  if (size > bundle.budgetBytes) {
    throw new Error(
      `${bundle.name}: ${bundle.path} is ${formatBytes(size)}, above ${formatBytes(bundle.budgetBytes)}`,
    );
  }
  return `${bundle.name}: ${formatBytes(size)}`;
}

const results = await Promise.all(surfaces.map((surface) => assertSurface(surface)));
const hostResults = await Promise.all(extensionHostBundles.map(assertExtensionHostBundle));

for (const line of [...results.flat(), ...hostResults]) {
  process.stdout.write(`${line}\n`);
}
