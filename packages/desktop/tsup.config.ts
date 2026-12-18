import { defineConfig, type Options } from 'tsup';

const emitSourceMaps = process.env.DOCBLOCKS_SOURCEMAPS === 'true';

/**
 * Builds the Electron main process and preload script to CommonJS.
 *
 * Each entry type-checks against its dedicated tsconfig so a preload
 * file accidentally importing a main-only module (or vice versa) is
 * caught at compile time rather than surfacing as a runtime crash.
 */
export const desktopTsupOptions = [
  // Main process — Node runtime, no DOM globals.
  {
    // The narration engine runs ONNX Runtime in its own utility process.
    // So does semantic search's embedding model.
    entry: {
      main: 'main/main.ts',
      'kokoro-utility': 'main/speech/kokoro-utility.ts',
      'embedding-utility': 'main/embeddings/embedding-utility.ts',
    },
    outDir: 'dist/main',
    format: ['cjs'],
    platform: 'node',
    target: 'node20',
    // Production builds are distributed without source maps. Opt in for a
    // local diagnostic build with DOCBLOCKS_SOURCEMAPS=true.
    sourcemap: emitSourceMaps,
    clean: true,
    shims: false,
    tsconfig: 'tsconfig.main.json',
    // The renderer's DocBlocks/Squisq graph is already emitted by Vite. Bundle
    // the small slice of DocBlocks core used by main so electron-builder only
    // has to copy dependencies that are genuinely loaded at runtime.
    noExternal: [
      /^@bendyline\/docblocks(?:\/|$)/u,
      // Speech uses synchronous core helpers. Core is ESM-only too, so these
      // small subpaths stay bundled and core remains a dev dependency.
      /^@bendyline\/gezel(?:\/|$)/u,
      // The app kit's AI host and bridge: small, ESM-only, no dependencies of
      // their own. Its lazy `import()` of the app SDK stays external with it.
      /^@bendyline\/gezel-app-kit(?:\/|$)/u,
    ],
    // The Gezel app SDK ships ESM only (its exports have no `require`
    // condition), while this bundle is CJS. It must stay external and be
    // reached with a dynamic `import()`, which esbuild preserves for external
    // specifiers; bundling it would inline an ESM graph into CJS output.
    external: [
      'electron',
      'electron-updater',
      // electron-updater's own runtime, shared rather than bundled a second time.
      'builder-util-runtime',
      'chokidar',
      'electron-window-state',
      '@bendyline/gezel-app-sdk',
      '@bendyline/gezel-inference',
      // ESM only as well; the embedding utility reaches it with `import()`.
      '@bendyline/gezel-knowledge',
      // A native addon: unpacked from app.asar by electron-builder and loaded
      // only by the narration utility process.
      'onnxruntime-node',
    ],
    outExtension: () => ({ js: '.cjs' }),
  },
  // Preload — runs in renderer sandbox with limited Node APIs + DOM.
  {
    entry: { preload: 'preload/preload.ts' },
    outDir: 'dist/preload',
    format: ['cjs'],
    platform: 'node',
    target: 'node20',
    sourcemap: emitSourceMaps,
    clean: true,
    shims: false,
    tsconfig: 'tsconfig.preload.json',
    // A sandboxed Electron preload only receives Electron's deliberately
    // limited `require` implementation. Bundle shared runtime validators into
    // the preload instead of leaving workspace-package imports for runtime.
    // The app kit's preload bridge is bundled too: it needs nothing but ipcRenderer.
    noExternal: [/^@bendyline\/docblocks(?:\/|$)/u, /^@bendyline\/gezel-app-kit(?:\/|$)/u],
    external: ['electron'],
    outExtension: () => ({ js: '.cjs' }),
  },
] satisfies [Options, Options];

export default defineConfig(desktopTsupOptions);
