import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { harperWasmPlugin } from '../../scripts/vite-harper-wasm.js';
import { ironCalcWasmPlugin } from '../../scripts/vite-ironcalc-wasm.js';
import { squisqAwareViteCacheDir } from '../../scripts/vite-squisq-dep-cache.js';
import { squisqAwareScanEntries } from '../../scripts/vite-squisq-scan-entries.js';
import { thirdPartyComponentManifestPlugin } from '../../scripts/vite-third-party-manifest.js';
import { workerSafeBuilds, workerSafeDevDependencies } from '../../scripts/vite-worker-builds.js';
import { DESKTOP_DEV_SERVER_PORT, desktopRendererMarker } from './scripts/dev-renderer-marker.js';

// Mirror of the same helper in packages/site/vite.config.ts — see there for
// the rationale.
const stripBrokenSourcemapPragmas = (): Plugin => ({
  name: 'strip-broken-sourcemap-pragmas',
  enforce: 'pre',
  transform(code, id) {
    if (
      id.includes('/@bendyline/squisq-video/dist/') ||
      id.includes('\\@bendyline\\squisq-video\\dist\\') ||
      id.includes('/genson-js/dist/') ||
      id.includes('\\genson-js\\dist\\')
    ) {
      return {
        code: code.replace(/\n?\/\/# sourceMappingURL=.*$/m, ''),
        map: null,
      };
    }
    return null;
  },
});

function isDeferredFeatureAsset(fileName: string): boolean {
  const baseName = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName;
  // Keep lazy chunks out of the initial modulePreload: the export pipeline
  // and Monaco (loaded on first editor mount via squisq's canonical
  // `@bendyline/squisq-editor-react/monaco` entry) should not be prefetched
  // up front. Vite names the dynamic-import chunk after `monaco.js`.
  return baseName.startsWith('export-') || baseName.startsWith('monaco');
}

function resolveModulePreloadDependencies(_filename: string, deps: string[]): string[] {
  return deps.filter((dep) => !isDeferredFeatureAsset(dep));
}

// Linking or unlinking Squisq moves where its nested dependencies resolve
// without changing anything Vite hashes, so the dependency cache is stamped
// with the link state and cleared when that state changes — see the helper.
const cacheDir = squisqAwareViteCacheDir(__dirname);

/**
 * Renderer Vite config. Mirrors packages/site/vite.config.ts but with:
 *   - base: './' so asset URLs resolve under the custom app:// protocol
 *   - outDir: dist/renderer so it sits alongside dist/main + dist/preload
 *   - dev server on port 5221 (site uses 5220)
 */
export default defineConfig({
  root: path.resolve(__dirname, 'renderer'),
  cacheDir,
  base: './',
  publicDir: path.resolve(__dirname, 'renderer/public'),
  plugins: [
    stripBrokenSourcemapPragmas(),
    harperWasmPlugin(),
    ironCalcWasmPlugin(),
    thirdPartyComponentManifestPlugin(),
    // Lets `dev:electron` wait for this server rather than whatever holds the port.
    desktopRendererMarker(),
    // The workspace-index worker parses Markdown; see the helper.
    workerSafeDevDependencies(),
    react(),
  ],
  resolve: {
    preserveSymlinks: false,
    // Force a single monaco-editor copy — see packages/site/vite.config.ts for
    // the full rationale (linked-dev squisq otherwise pulls a different
    // monaco-editor version for the editor than this app's `?worker` imports
    // use, and the language workers must match the editor's version).
    dedupe: ['react', 'react-dom', 'monaco-editor'],
    alias: [
      // No monaco-editor alias: DocBlocks gets Monaco straight from squisq's
      // canonical entry (`@bendyline/squisq-editor-react/monaco`, loaded by its
      // useMonacoLoader). squisq owns which slice of Monaco ships — DocBlocks no
      // longer maintains its own slim build (an easy way to silently drop the
      // suggest widget, as it did before).
      {
        find: '@bendyline/docblocks-react/styles',
        replacement: path.resolve(__dirname, '../react/src/styles/docblocks.css'),
      },
      {
        find: '@bendyline/docblocks-react/workspace-index-worker',
        replacement: path.resolve(__dirname, '../react/src/WorkspaceIndex/worker.ts'),
      },
      {
        find: /^@bendyline\/docblocks-react$/,
        replacement: path.resolve(__dirname, '../react/src/index.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/indexeddb',
        replacement: path.resolve(__dirname, '../core/src/filesystem/indexeddb.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/memory',
        replacement: path.resolve(__dirname, '../core/src/filesystem/memory.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/native',
        replacement: path.resolve(__dirname, '../core/src/filesystem/native.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/electron',
        replacement: path.resolve(__dirname, '../core/src/filesystem/electron.ts'),
      },
      // Every core subpath the renderer imports needs an alias. An unaliased one
      // resolves to core's dist, a second copy of core whose FsError class fails
      // `instanceof` checks against the src copy's.
      {
        find: '@bendyline/docblocks/filesystem/host',
        replacement: path.resolve(__dirname, '../core/src/filesystem/host.ts'),
      },
      {
        find: '@bendyline/docblocks/share',
        replacement: path.resolve(__dirname, '../core/src/share/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/filesystem$/,
        replacement: path.resolve(__dirname, '../core/src/filesystem/index.ts'),
      },
      {
        find: '@bendyline/docblocks/workspace',
        replacement: path.resolve(__dirname, '../core/src/workspace/index.ts'),
      },
      // The string alias above matches only '/workspace' and '/workspace/...'.
      {
        find: /^@bendyline\/docblocks\/workspace-index$/,
        replacement: path.resolve(__dirname, '../core/src/workspace-index/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/workspace-settings$/,
        replacement: path.resolve(__dirname, '../core/src/workspace-settings/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/properties$/,
        replacement: path.resolve(__dirname, '../core/src/properties/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/folders$/,
        replacement: path.resolve(__dirname, '../core/src/folders/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/voice-notes$/,
        replacement: path.resolve(__dirname, '../core/src/voice-notes/index.ts'),
      },
      {
        find: '@bendyline/docblocks/host',
        replacement: path.resolve(__dirname, '../core/src/host/index.ts'),
      },
      {
        find: '@bendyline/docblocks/document',
        replacement: path.resolve(__dirname, '../core/src/document/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks$/,
        replacement: path.resolve(__dirname, '../core/src/index.ts'),
      },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    // Keep production artifacts lean and avoid publishing renderer sources.
    // Vite's dev server still provides normal debugging support; a release-like
    // diagnostic build can opt in explicitly.
    sourcemap: process.env.DOCBLOCKS_SOURCEMAPS === 'true',
    // Known large chunks have surface-specific limits in
    // scripts/check-bundle-size.ts; keep Vite's generic warning aligned.
    chunkSizeWarningLimit: 8_000,
    modulePreload: {
      resolveDependencies: resolveModulePreloadDependencies,
    },
  },
  worker: {
    format: 'es',
    plugins: () => [workerSafeBuilds()],
  },
  server: {
    port: DESKTOP_DEV_SERVER_PORT,
    strictPort: true,
    open: false,
    fs: {
      // Local Squisq development uses package symlinks into ../squisq.
      // Its editor CSS imports Font Awesome, whose relative webfont URLs
      // resolve through that real path and must be served by Vite.
      // The workspace index's retrieval package is linked from ../gezel until it is published.
      allow: [
        path.resolve(__dirname, '../..'),
        path.resolve(__dirname, '../../../squisq'),
        path.resolve(__dirname, '../../../gezel'),
      ],
    },
  },
  optimizeDeps: {
    // Scan Squisq's built modules and the workspace-index worker at startup
    // too. Otherwise their dependencies are found only when a feature first
    // loads them, and each find re-optimizes and reloads the renderer.
    entries: squisqAwareScanEntries({
      viteRoot: path.resolve(__dirname, 'renderer'),
      appEntries: ['index.html', 'workspace-index.worker.ts'],
    }),
    // The scan above discovers Squisq's dependencies on its own; the notes
    // below record why each entry was first added. An entry here still
    // matters: it resolves from this repo's root rather than from the
    // importing package, so with Squisq linked it keeps DocBlocks' installed
    // copy of a package that both checkouts install. Do not add an entry just
    // because Vite discovered it late — extend the scan entries instead.
    include: [
      'monaco-editor',
      '@tiptap/core',
      '@tiptap/react',
      '@tiptap/starter-kit',
      '@tiptap/extension-document',
      '@tiptap/extension-heading',
      '@tiptap/extension-table',
      '@tiptap/extension-table-row',
      '@tiptap/extension-table-cell',
      '@tiptap/extension-table-header',
      '@tiptap/extension-task-list',
      '@tiptap/extension-task-item',
      '@tiptap/extension-list-item',
      '@tiptap/extension-ordered-list',
      '@tiptap/extension-paragraph',
      '@tiptap/extension-placeholder',
      '@tiptap/extension-link',
      '@tiptap/extension-image',
      '@tiptap/extension-mention',
      '@tiptap/extension-text',
      '@tiptap/suggestion',
      '@tiptap/pm/state',
      '@tiptap/pm/view',
      '@tiptap/pm/keymap',
      '@tiptap/pm/model',
      '@tiptap/pm/transform',
      '@tiptap/pm/commands',
      '@tiptap/pm/schema-list',
      // Video export is also loaded from excluded linked-Squisq packages.
      // Pre-bundle its browser dependencies so opening the first video dialog
      // does not make Vite discover them and reload away the open dialog.
      // ffmpeg.wasm is deliberately absent: no surface distributes the
      // GPL-licensed core, and MP4 export runs on WebCodecs + mp4-muxer.
      'html2canvas',
      // See packages/site/vite.config.ts — harper is reached by a dynamic
      // import inside the excluded editor package and must be pre-optimized
      // rather than discovered when the first document opens.
      'harper.js',
      // Same for RNNoise, reached from the media-edit worker.
      '@bendyline/squisq-video-react > @shiguredo/rnnoise-wasm',
      // The optional formula backend is reached through a dynamic import.
      // Pre-optimize its glue so first use cannot reload the renderer.
      '@ironcalc/wasm',
      // Mermaid is a lazy dependency of the excluded squisq-react package.
      // Explicit optimization provides ESM interop for its CommonJS deps.
      'mermaid',
      'localforage',
      'extend',
      'debug',
      'format',
      'genson-js',
      'jszip',
      // Squisq formats is excluded for linked development, so its nested CJS
      // XML parser must receive an ESM interop wrapper explicitly.
      '@bendyline/squisq-formats > @xmldom/xmldom',
      'ngeohash',
      'pako',
      'lie',
      'immediate',
      'setimmediate',
      'readable-stream',
      'inherits',
      'core-util-is',
      'isarray',
      'safe-buffer',
      'string_decoder',
      'process-nextick-args',
      'util-deprecate',
    ],
    exclude: [
      // sqlite-wasm finds its .wasm beside its module; pre-bundling would move one but not the other.
      '@sqlite.org/sqlite-wasm',
      '@bendyline/squisq',
      '@bendyline/squisq-react',
      '@bendyline/squisq-editor-react',
      '@bendyline/squisq-formats',
      '@bendyline/squisq-video',
      '@bendyline/squisq-video-react',
    ],
  },
});
