/**
 * Entries for a dev server's `optimizeDeps.entries`, chosen so Vite's startup
 * dependency scan finds every npm dependency the app can load.
 *
 * Vite pre-bundles a dev server's npm dependencies, and finds them by crawling
 * the import graph from its entries. The crawl stops at two kinds of edges:
 *
 * - **Excluded packages.** The `@bendyline/squisq*` packages are excluded so
 *   linked development serves their `dist/` live. The crawl never enters
 *   them, so it misses everything they import: remark, Tiptap, pdf-lib,
 *   pdfjs, hyparquet, mermaid, Monaco's deep modules, and so on.
 * - **Workers.** `?worker` imports and `new Worker(new URL(…))` are not
 *   followed, so a worker's own dependencies stay hidden too.
 *
 * Vite does find those dependencies later, when a feature first loads the
 * module that imports them. Every late find re-optimizes and makes each open
 * page reload, so opening a document, exporting a PDF or importing a Parquet
 * file resets the app mid-task.
 *
 * Hand-maintained `optimizeDeps.include` lists fixed one late find at a time
 * and drifted out of date with every Squisq release. This helper gives the
 * scanner everything it would otherwise miss:
 *
 * - the app's own entries (its HTML pages and worker modules), and
 * - every built module of the browser-facing Squisq packages, wherever they
 *   are installed or linked.
 *
 * Vite then discovers all of it at startup, through its own resolver, in one
 * optimization pass.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Squisq packages that never reach a browser: their dependencies must not be pre-bundled for one. */
const NODE_ONLY_SQUISQ_PACKAGES = new Set(['squisq-cli']);

/** Built ES modules, not declarations, source maps or CommonJS. */
const BUILT_MODULE = /\.m?js$/;

/** Classic-script bundles: no imports to find, megabytes to parse. */
const GLOBAL_BUNDLE = /\.global\.m?js$/;

/** Build-time Vite plugins, which run in Node. */
const NODE_TOOLING_DIR = 'vite';

function toPosix(file: string): string {
  return file.replace(/\\/g, '/');
}

/**
 * Real directories of the browser-facing Squisq packages: registry copies or
 * the `..\squisq` checkout when linked. The real path matters: Vite serves a
 * linked package from there and resolves its dependencies from there.
 */
function squisqPackageDirs(root: string): string[] {
  const scopeDir = path.join(root, 'node_modules', '@bendyline');
  let names: string[];
  try {
    names = fs.readdirSync(scopeDir);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const name of names.sort()) {
    if (name !== 'squisq' && !name.startsWith('squisq-')) continue;
    if (NODE_ONLY_SQUISQ_PACKAGES.has(name)) continue;
    try {
      dirs.push(fs.realpathSync(path.join(scopeDir, name)));
    } catch {
      // A dangling link (the sibling checkout moved); nothing to scan.
    }
  }
  return dirs;
}

/** Every built module of one Squisq package, sorted; [] before it is built. */
function builtModules(packageDir: string): string[] {
  const dist = path.join(packageDir, 'dist');
  let files: string[];
  try {
    files = fs.readdirSync(dist, { recursive: true, encoding: 'utf8' });
  } catch {
    return [];
  }
  return files
    .map(toPosix)
    .filter(
      (file) =>
        BUILT_MODULE.test(file) &&
        !GLOBAL_BUNDLE.test(file) &&
        file.split('/')[0] !== NODE_TOOLING_DIR,
    )
    .sort()
    .map((file) => toPosix(path.join(dist, file)));
}

export interface ScanEntriesOptions {
  /** The Vite config's `root`; relative app entries resolve against it. */
  viteRoot: string;
  /**
   * The app's own entries: its HTML pages plus every worker module it loads
   * through `?worker`. Exact paths, not globs.
   */
  appEntries: string[];
  /** Repository root whose `node_modules` holds Squisq. Tests override it. */
  repoRoot?: string;
}

/**
 * Absolute, POSIX-style paths for `optimizeDeps.entries`: the app's entries
 * followed by every built Squisq module.
 *
 * Vite reads the entries as exact paths only while none of them looks like a
 * glob. A single glob makes it glob all of them while ignoring
 * `node_modules`, which would silently drop registry-installed Squisq. Pass
 * exact paths only.
 */
export function squisqAwareScanEntries(options: ScanEntriesOptions): string[] {
  const appEntries = options.appEntries.map((entry) =>
    toPosix(path.resolve(options.viteRoot, entry)),
  );
  const squisqEntries = squisqPackageDirs(options.repoRoot ?? repoRoot).flatMap(builtModules);
  return [...appEntries, ...squisqEntries];
}
