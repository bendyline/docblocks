import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readdirSync, readFileSync } from 'node:fs';
import { thirdPartyComponentManifestPlugin } from '../../../scripts/vite-third-party-manifest.js';
import { harperWasmPlugin } from '../../../scripts/vite-harper-wasm.js';
import { ironCalcWasmPlugin } from '../../../scripts/vite-ironcalc-wasm.js';

const baseConfig = defineConfig({
  base: './',
  plugins: [
    harperWasmPlugin(),
    ironCalcWasmPlugin(),
    thirdPartyComponentManifestPlugin(),
    react(),
    {
      name: 'docblocks-font-licenses',
      generateBundle() {
        const licensesDir = path.resolve(__dirname, '../../site/public/fonts/licenses');
        for (const filename of readdirSync(licensesDir)) {
          this.emitFile({
            type: 'asset',
            fileName: `fonts/licenses/${filename}`,
            source: readFileSync(path.join(licensesDir, filename), 'utf8'),
          });
        }
      },
    },
  ],
  root: path.resolve(__dirname),
  // Write every non-ASCII character in the bundle as a backslash-u escape
  // rather than the character itself. Libraries keep text-direction controls and
  // zero-width characters as literals in lookup tables and regexes (the HTML
  // entity decoder, KaTeX); invisible in a file, those read as hidden-code
  // tricks to scanners such as the VS Code Marketplace's. Vite applies this to
  // the final minify of every chunk and worker, dependencies included.
  esbuild: { charset: 'ascii' },
  build: {
    outDir: path.resolve(__dirname, '../dist/webview'),
    emptyOutDir: true,
    // Known large chunks have surface-specific limits in
    // scripts/check-bundle-size.ts; keep Vite's generic warning aligned.
    chunkSizeWarningLimit: 8_000,
    rollupOptions: {
      output: {
        entryFileNames: 'index.js',
        assetFileNames: '[name][extname]',
      },
    },
  },
  resolve: {
    preserveSymlinks: false,
    // Force a single monaco-editor copy — see packages/site/vite.config.ts for
    // the rationale (the editor comes from linked squisq, the language-service
    // `?worker` imports from this package's copy; they must be one version).
    dedupe: ['react', 'react-dom', 'monaco-editor'],
    alias: [
      // No monaco-editor alias: the webview gets Monaco straight from squisq's
      // canonical entry (`@bendyline/squisq-editor-react/monaco`, via its
      // useMonacoLoader). squisq owns which slice of Monaco ships — no local
      // slim build to maintain (or to silently drop the suggest widget).
      {
        find: '@bendyline/docblocks-react/styles',
        replacement: path.resolve(__dirname, '../../react/src/styles/docblocks.css'),
      },
      {
        find: '@bendyline/docblocks-react/export',
        replacement: path.resolve(__dirname, '../../react/src/Export/public-api.ts'),
      },
      {
        find: '@bendyline/docblocks-react/settings',
        replacement: path.resolve(__dirname, '../../react/src/Settings/public-api.ts'),
      },
      {
        find: /^@bendyline\/docblocks-react$/,
        replacement: path.resolve(__dirname, '../../react/src/index.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/indexeddb',
        replacement: path.resolve(__dirname, '../../core/src/filesystem/indexeddb.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/memory',
        replacement: path.resolve(__dirname, '../../core/src/filesystem/memory.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/native',
        replacement: path.resolve(__dirname, '../../core/src/filesystem/native.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/electron',
        replacement: path.resolve(__dirname, '../../core/src/filesystem/electron.ts'),
      },
      {
        find: '@bendyline/docblocks/filesystem/host',
        replacement: path.resolve(__dirname, '../../core/src/filesystem/host.ts'),
      },
      {
        find: '@bendyline/docblocks/share',
        replacement: path.resolve(__dirname, '../../core/src/share/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/filesystem$/,
        replacement: path.resolve(__dirname, '../../core/src/filesystem/index.ts'),
      },
      {
        find: '@bendyline/docblocks/workspace',
        replacement: path.resolve(__dirname, '../../core/src/workspace/index.ts'),
      },
      // The string alias above matches only '/workspace' and '/workspace/...';
      // unaliased, these load core's dist, whose FsError fails `instanceof`.
      {
        find: /^@bendyline\/docblocks\/workspace-index$/,
        replacement: path.resolve(__dirname, '../../core/src/workspace-index/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/workspace-settings$/,
        replacement: path.resolve(__dirname, '../../core/src/workspace-settings/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/properties$/,
        replacement: path.resolve(__dirname, '../../core/src/properties/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/folders$/,
        replacement: path.resolve(__dirname, '../../core/src/folders/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks\/voice-notes$/,
        replacement: path.resolve(__dirname, '../../core/src/voice-notes/index.ts'),
      },
      {
        find: '@bendyline/docblocks/host',
        replacement: path.resolve(__dirname, '../../core/src/host/index.ts'),
      },
      {
        find: '@bendyline/docblocks/document',
        replacement: path.resolve(__dirname, '../../core/src/document/index.ts'),
      },
      {
        find: '@bendyline/docblocks/vscode',
        replacement: path.resolve(__dirname, '../../core/src/vscode/index.ts'),
      },
      {
        find: /^@bendyline\/docblocks$/,
        replacement: path.resolve(__dirname, '../../core/src/index.ts'),
      },
    ],
  },
  optimizeDeps: {
    // The editor is loaded dynamically from linked Squisq, outside Vite's
    // startup scan. Pre-optimize its direct Tiptap entries so the first opened
    // document does not trigger dependency discovery and a webview reload.
    // Use Monaco's API-only entry here: optimizing the package root pulls the
    // complete editor.main contribution set into VS Code development loads.
    // Mermaid remains explicit for CommonJS dependency interop.
    include: [
      'monaco-editor/esm/vs/editor/editor.api.js',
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
      'mermaid',
      // See packages/site/vite.config.ts — harper is reached by a dynamic
      // import inside the excluded editor package and must be pre-optimized
      // rather than discovered when the first document opens.
      'harper.js',
      // Same for RNNoise, reached from the media-edit worker.
      '@bendyline/squisq-video-react > @shiguredo/rnnoise-wasm',
      // Formula sessions dynamically import the optional IronCalc backend.
      '@ironcalc/wasm',
      // Squisq formats is excluded for linked development, so its nested CJS
      // XML parser must receive an ESM interop wrapper explicitly.
      '@bendyline/squisq-formats > @xmldom/xmldom',
    ],
    exclude: [
      '@bendyline/squisq',
      '@bendyline/squisq-react',
      '@bendyline/squisq-editor-react',
      '@bendyline/squisq-formats',
      '@bendyline/squisq-video',
      '@bendyline/squisq-video-react',
    ],
  },
});

// Squisq's `/vite` entry is ESM only and this package is not `"type":
// "module"`, so Vite loads this file as CommonJS, where only a dynamic import
// reaches that entry.
export default defineConfig(async () => {
  const { rnnoiseWasmPlugin } = await import('@bendyline/squisq-video-react/vite');
  return {
    ...baseConfig,
    plugins: [
      // RNNoise (audio cleanup) as one emitted rnnoise.wasm, fetched only when
      // a clip is denoised. Without it the 3.6 MB WASM ships twice as 4.8 MB
      // of base64 in JavaScript (the media-edit worker and the main-thread
      // fallback): an opaque blob decoded and run at load, which code scanners
      // such as the Marketplace's distrust.
      rnnoiseWasmPlugin(),
      ...(baseConfig.plugins ?? []),
    ],
    worker: {
      // The media-edit worker imports RNNoise statically. Workers stay IIFE
      // here (Vite's default), which the plugin supports.
      plugins: () => [rnnoiseWasmPlugin()],
      // Name worker assets like the page's (build.rollupOptions above), so
      // the worker and the main-thread fallback share one rnnoise.wasm rather
      // than shipping a hashed second copy under assets/.
      rollupOptions: { output: { assetFileNames: '[name][extname]' } },
    },
  };
});
