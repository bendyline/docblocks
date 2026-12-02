import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { DepOptimizationOptions, Plugin } from 'vite';

type EsbuildPlugin = NonNullable<
  NonNullable<DepOptimizationOptions['esbuildOptions']>['plugins']
>[number];

/**
 * Packages whose `browser` export needs a DOM, mapped to the DOM-only file
 * and the file their own `worker` export points at.
 *
 * decode-named-character-reference (micromark, so every Markdown parse)
 * decodes entities through `document.createElement` in its browser build.
 */
const DOM_ONLY_BROWSER_BUILDS: Readonly<Record<string, { dom: string; worker: string }>> = {
  'decode-named-character-reference': { dom: '/index.dom.js', worker: '/index.js' },
};

/**
 * Vite bundles workers with the page's resolve conditions, so a package's
 * DOM-only `browser` build wins inside a worker too and throws on load
 * ("document is not defined"). For worker bundles only, resolve those
 * packages to the build their `worker` export names.
 */
export function workerSafeBuilds(): Plugin {
  return {
    name: 'docblocks-worker-safe-builds',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      const build = DOM_ONLY_BROWSER_BUILDS[source];
      if (!build) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || !resolved.id.endsWith(build.dom)) return resolved;
      return { ...resolved, id: `${resolved.id.slice(0, -build.dom.length)}${build.worker}` };
    },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Loads each DOM-only build as the worker build beside it, wherever the package is installed. */
export function workerSafeDependencyBuilds(): EsbuildPlugin {
  return {
    name: 'docblocks-worker-safe-dependency-builds',
    setup(build) {
      for (const [name, { dom, worker }] of Object.entries(DOM_ONLY_BROWSER_BUILDS)) {
        const file = `${name}${dom}`.split('/').map(escapeRegExp).join('[\\\\/]');
        build.onLoad({ filter: new RegExp(`[\\\\/]${file}$`) }, async (args) => {
          const directory = path.dirname(args.path);
          return {
            contents: await readFile(path.join(directory, worker.slice(1)), 'utf8'),
            resolveDir: directory,
            loader: 'js',
          };
        });
      }
    },
  };
}

/**
 * `workerSafeBuilds` for the dev server, where `worker.plugins` never runs:
 * a worker there imports its npm dependencies from the page's pre-bundle,
 * built once with the page's conditions. So the pre-bundle carries the
 * worker-safe build, for the page too. Without it every Markdown parse in the
 * workspace-index worker throws, and search finds only file names. A build
 * keeps the page's smaller DOM build.
 */
export function workerSafeDevDependencies(): Plugin {
  return {
    name: 'docblocks-worker-safe-dev-dependencies',
    apply: 'serve',
    config: () => ({
      optimizeDeps: { esbuildOptions: { plugins: [workerSafeDependencyBuilds()] } },
    }),
  };
}
