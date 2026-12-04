import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { rnnoiseWasmPlugin } from '@bendyline/squisq-video-react/vite';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';
import docblocksPackage from '../core/package.json';
import { SITE_PRECACHE_GLOB, SITE_PRECACHE_MAX_BYTES } from '../../scripts/site-precache-policy.js';
import { harperWasmPlugin } from '../../scripts/vite-harper-wasm.js';
import { ironCalcWasmPlugin } from '../../scripts/vite-ironcalc-wasm.js';
import { squisqAwareViteCacheDir } from '../../scripts/vite-squisq-dep-cache.js';
import { squisqAwareScanEntries } from '../../scripts/vite-squisq-scan-entries.js';
import { thirdPartyComponentManifestPlugin } from '../../scripts/vite-third-party-manifest.js';

// Linked Squisq packages resolve to their already-compiled workspace `dist`
// files. Letting the React plugin feed those large JavaScript chunks through
// Babel again makes the first lazy Monaco/video request slow enough to exceed
// the site E2E action timeout on Windows. DocBlocks TS/TSX still goes through
// the normal React transform; only precompiled sibling-package output skips it.
const linkedSquisqDistJavaScript = /[/\\]squisq[/\\]packages[/\\][^/\\]+[/\\]dist[/\\].*\.js$/;

// Strips //# sourceMappingURL pragmas from upstream packages whose published
// tarballs reference sourcemaps or sources that aren't actually shipped, so
// Vite stops logging "missing source files" warnings on every dev request.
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

const STATIC_DIRECTORY_INDEX_ROUTES = new Set([
  '/apps/',
  '/cli/',
  '/web/',
  '/desktop/',
  '/docs/',
  '/formats/',
  '/privacy/',
  '/terms/',
  '/vscode/',
]);

function rewriteStaticDirectoryIndexUrl(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return requestUrl;
  const url = new URL(requestUrl, 'http://localhost');
  if (!STATIC_DIRECTORY_INDEX_ROUTES.has(url.pathname)) return requestUrl;
  return `${url.pathname}index.html${url.search}`;
}

/**
 * Vite's MPA middleware serves public files by their exact path but does not
 * resolve `/desktop/` to `/desktop/index.html`. Keep the root editor isolated
 * while giving the real static directories normal web-server index behavior
 * during both development and `vite preview`.
 */
const serveStaticDirectoryIndexes = (): Plugin => ({
  name: 'serve-static-directory-indexes',
  configureServer(server) {
    server.middlewares.use((request, _response, next) => {
      request.url = rewriteStaticDirectoryIndexUrl(request.url);
      next();
    });
  },
  configurePreviewServer(server) {
    server.middlewares.use((request, _response, next) => {
      request.url = rewriteStaticDirectoryIndexUrl(request.url);
      next();
    });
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

// PWA packaging. The whole dist is precached (~58 MB) so every feature —
// export formats, Monaco language workers, theme fonts, and the harper
// proofing and IronCalc formula engines — works offline even if the user
// never touched them while online. That is a deliberate product decision: never let functionality
// break offline to save bandwidth. Precaching runs during service-worker
// install, which never blocks the page, so the app stays usable throughout.
const docblocksPwa = (): Plugin[] =>
  VitePWA({
    strategies: 'injectManifest',
    srcDir: 'src',
    filename: 'sw.ts',
    // Updates are prompt-based: the shell shows an "Update available" status
    // notice that opens Reload/Later controls only when clicked. Never
    // auto-reload mid-edit.
    registerType: 'prompt',
    // The page CSP (`script-src 'self'`) forbids inline scripts, and we need
    // the update callbacks anyway — registration lives in src/pwa.ts.
    injectRegister: false,
    devOptions: { enabled: false }, // SW exists only in build/preview
    manifest: {
      name: 'DocBlocks',
      short_name: 'DocBlocks',
      description:
        'A local-first markdown document editor that runs entirely in your browser. Your files stay on your device.',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      // Prefer the custom titlebar when the browser supports it — the WCO
      // CSS lives in docblocks.css under `@media (display-mode:
      // window-controls-overlay)`. 'standalone' is the fallback.
      display_override: ['window-controls-overlay', 'standalone'],
      theme_color: '#f3eede',
      // Matches theme_color, so an installed app does not flash white on launch.
      background_color: '#f3eede',
      categories: ['productivity'],
      // A document editor has to rotate; without this an installed app can be
      // locked to whatever orientation it launched in.
      orientation: 'any',
      // Chrome on Android only shows the rich install dialog when a `narrow`
      // screenshot exists — otherwise it falls back to the mini-infobar.
      // Regenerate with `node packages/site/design/capture-screenshots.mjs`;
      // sizes must match the files.
      screenshots: [
        {
          src: 'screenshots/narrow-editor.png',
          sizes: '720x1280',
          type: 'image/png',
          form_factor: 'narrow',
          label: 'Editing a Markdown document on a phone',
        },
        {
          src: 'screenshots/wide-editor.png',
          sizes: '1920x1080',
          type: 'image/png',
          form_factor: 'wide',
          label: 'The DocBlocks editor with the file explorer open',
        },
      ],
      launch_handler: { client_mode: 'focus-existing' },
      // Installed-app OS integration (Chromium desktop): double-clicking a
      // markdown file or a DocBlocks bundle opens it here (consumed by the
      // shell's launchQueue effect), and the taskbar jump list offers a
      // fresh document (`?action=new`, handled by the shell on boot).
      file_handlers: [
        {
          action: '/',
          accept: {
            'text/markdown': ['.md', '.markdown'],
            'application/x-docblocks': ['.dbk'],
          },
        },
      ],
      shortcuts: [
        {
          name: 'New document',
          url: '/?action=new',
          icons: [{ src: 'icons/pwa-192.png', sizes: '192x192', type: 'image/png' }],
        },
      ],
      icons: [
        { src: 'icons/pwa-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icons/pwa-512.png', sizes: '512x512', type: 'image/png' },
        { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    injectManifest: {
      // Everything in dist. CNAME has no extension so it stays out.
      globPatterns: [SITE_PRECACHE_GLOB],
      // Workbox's default cap is 2 MiB, which would SILENTLY drop the main
      // bundle, ts.worker (6 MB), and each harper binary (~16 MB) from the
      // precache.
      // The post-build precache gate fails if an eligible file exceeds this
      // cap or is absent from the generated manifest.
      maximumFileSizeToCacheInBytes: SITE_PRECACHE_MAX_BYTES,
    },
  });

// Linking or unlinking Squisq moves where its nested dependencies resolve
// without changing anything Vite hashes, so the dependency cache is stamped
// with the link state and cleared when that state changes — see the helper.
const cacheDir = squisqAwareViteCacheDir(__dirname);

export default defineConfig({
  cacheDir,
  // The root remains the SPA editor, while product and policy routes are
  // real static documents copied from public/. Do not rewrite their 404s to
  // the editor during development or preview.
  appType: 'mpa',
  base: process.env.VITE_BASE || '/',
  define: {
    __DOCBLOCKS_VERSION__: JSON.stringify(docblocksPackage.version),
    // The build instant; About shows it as the viewer's local day (a UTC day
    // read as tomorrow for anyone west of Greenwich in the evening).
    __DOCBLOCKS_BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    stripBrokenSourcemapPragmas(),
    serveStaticDirectoryIndexes(),
    harperWasmPlugin(),
    ironCalcWasmPlugin(),
    // RNNoise (audio cleanup) as one emitted rnnoise.wasm, fetched only when
    // a clip is denoised. Without it the 3.6 MB WASM rides inside the
    // media-edit worker as 4.8 MB of base64, so the clip editor's waveform
    // waited seconds (tens on a first visit) for a model it never uses.
    rnnoiseWasmPlugin(),
    thirdPartyComponentManifestPlugin(),
    react({ exclude: linkedSquisqDistJavaScript }),
    docblocksPwa(),
  ],
  resolve: {
    preserveSymlinks: false,
    // Force a single monaco-editor copy across the graph. Without this, the
    // symlinked (linked-dev) squisq resolves its OWN nested monaco-editor for
    // the editor, while this app's `?worker` imports resolve this package's
    // copy — and if the versions differ (they have: squisq 0.50 vs 0.53 here)
    // the language-service workers and the editor speak mismatched protocols.
    // Deduping makes linked dev resolve one copy, exactly as a normal install
    // does via squisq's monaco-editor peer dependency.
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
      // Keep the optional providers on source just like the shell. Resolving
      // these through package exports reads dist/, which tsup removes during
      // a clean rebuild while an existing dev server may still be serving it.
      {
        find: '@bendyline/docblocks-react/calculation',
        replacement: path.resolve(__dirname, '../react/src/Calculation/public-api.ts'),
      },
      {
        find: '@bendyline/docblocks-react/proofing',
        replacement: path.resolve(__dirname, '../react/src/Proofing/public-api.ts'),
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
      // The string alias above matches only '/workspace' and '/workspace/...';
      // unaliased, these load core's dist, whose FsError fails `instanceof`.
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
    // Known large chunks have surface-specific limits in
    // scripts/check-bundle-size.ts; keep Vite's generic warning aligned.
    chunkSizeWarningLimit: 8_000,
    modulePreload: {
      resolveDependencies: resolveModulePreloadDependencies,
    },
  },
  worker: {
    format: 'es',
    // The media-edit worker imports RNNoise statically; see `plugins`.
    plugins: () => [rnnoiseWasmPlugin()],
  },
  server: {
    port: 5220,
    // Interactive development should not fail just because an older local
    // server still owns 5220. Vite will announce and open the next free port.
    // Deterministic harnesses pass --strictPort explicitly.
    strictPort: false,
    open: true,
    fs: {
      // Allow serving files from the symlinked squisq workspace —
      // its CSS @imports `@fortawesome/fontawesome-free/css/all.min.css`,
      // which then references woff2 webfonts via relative url(). With
      // preserveSymlinks: false those resolve through squisq's realpath,
      // so we need to whitelist it for Vite to serve the font assets.
      allow: [path.resolve(__dirname, '../..'), path.resolve(__dirname, '../../../squisq')],
    },
  },
  optimizeDeps: {
    // Scan Squisq's built modules at startup too. Otherwise their
    // dependencies are found only when a feature first loads them, and each
    // find re-optimizes and reloads every open page. The public/ pages hold
    // no module scripts, so the editor page is the only app entry.
    entries: squisqAwareScanEntries({
      viteRoot: __dirname,
      appEntries: ['index.html'],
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
      '@tiptap/pm/history',
      '@tiptap/pm/tables',
      // Video export is also loaded from excluded linked-Squisq packages.
      // Pre-bundle its browser dependencies so opening the first video dialog
      // does not make Vite discover them and reload away the open dialog.
      // ffmpeg.wasm is deliberately absent: no surface distributes the
      // GPL-licensed core, and MP4 export runs on WebCodecs + mp4-muxer.
      'html2canvas',
      // Squisq's video code still imports ffmpeg.wasm's MIT JavaScript
      // wrappers, which Vite otherwise finds moments after startup and reloads
      // for. The wrappers fetch the core by URL only, so this bundles no core.
      '@ffmpeg/ffmpeg',
      '@ffmpeg/util',
      // Proofing reaches harper through a dynamic import inside the excluded
      // linked-Squisq editor, so Vite cannot discover it while scanning. Left
      // undeclared it is found the moment a document opens, and the resulting
      // re-optimization reloads the page out from under the editor.
      'harper.js',
      // Media edits reach RNNoise the same way: a dynamic import inside the
      // excluded video-react media-edit worker. Nested so it resolves both
      // linked (from Squisq's tree) and installed (hoisted).
      '@bendyline/squisq-video-react > @shiguredo/rnnoise-wasm',
      // Squisq's Markdown serializer is reached from an excluded package too.
      // Without an eager pre-bundle, Vite can discover remark-stringify while
      // a test page is loading and invalidate its mdast-util-to-markdown module
      // graph, producing transient failed requests after the shell has mounted.
      'remark-stringify',
      // Formula sessions dynamically import the optional IronCalc backend.
      // Pre-optimize its glue so first use does not invalidate the dev graph.
      '@ironcalc/wasm',
      // Data blocks render Squisq's grid, reached only through the excluded
      // editor. Its row virtualizer would otherwise be found on the first CSV
      // or data block, and the reload loads React twice under the open page.
      '@tanstack/react-virtual',
      // CJS transitive deps of squisq packages that need pre-bundling.
      // The squisq packages themselves are excluded (served from source
      // via symlinks for live dev), but their CJS deps must be bundled.
      // Mermaid is loaded dynamically from the excluded squisq-react package,
      // so Vite cannot discover it during dependency scanning. Pre-bundle it
      // explicitly so its CommonJS dayjs imports receive ESM interop wrappers.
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
      // The first PDF export must not discover new dependencies and reload
      // the editor before its download completes during linked development.
      '@bendyline/squisq-formats > pdf-lib',
      '@bendyline/squisq-formats > @pdf-lib/fontkit',
      '@bendyline/squisq-formats > @pdf-lib/upng',
      '@bendyline/squisq-formats > pdfjs-dist',
      '@bendyline/squisq-formats > pdfjs-dist/legacy/build/pdf.mjs',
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
      // The optional Parquet reader is already ESM. Discovering it through
      // the lazy formats entry must not reload an in-progress export either.
      'hyparquet',
      // Symlinked squisq packages — serve from source for live dev
      '@bendyline/squisq',
      '@bendyline/squisq-react',
      '@bendyline/squisq-editor-react',
      '@bendyline/squisq-formats',
      '@bendyline/squisq-video',
      '@bendyline/squisq-video-react',
    ],
  },
});
