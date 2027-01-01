import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * Resolution settings for the web extension bundle (`dist/extension.web.js`).
 * Shared by tsup.config.ts and test/web-extension-bundle.test.ts.
 */

/**
 * vscode.dev runs web extensions in a Web Worker, which has no DOM. Packages
 * that publish a DOM build under `browser` and a worker-safe one under
 * `worker` must resolve to the latter: decode-named-character-reference's
 * `index.dom.js` creates an element on load, which failed every workspace
 * catalog on vscode.dev. `module` is esbuild's default custom condition and
 * stays.
 */
export const WEB_EXTENSION_CONDITIONS: string[] = ['worker', 'module'];

const SOURCE_DIR = path.join(__dirname, 'src');

/**
 * A source module with a `.web.ts` sibling (`setupVersionCheck.ts` beside
 * `setupVersionCheck.web.ts`) is replaced by that sibling in the web bundle.
 * Desktop-only code, such as running `npm --version`, stays out of the
 * vscode.dev build entirely instead of failing at run time there.
 */
export const webExtensionSiblings: Plugin = {
  name: 'docblocks-web-extension-siblings',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\// }, (args) => {
      // path.relative, not startsWith: Windows drive letters differ in case
      // between __dirname and esbuild's importer paths.
      const fromSource = path.relative(SOURCE_DIR, args.importer);
      if (!fromSource || fromSource.startsWith('..') || path.isAbsolute(fromSource)) {
        return undefined;
      }
      const target = path.resolve(args.resolveDir, args.path).replace(/\.[cm]?[jt]s$/, '');
      const sibling = `${target}.web.ts`;
      return existsSync(sibling) ? { path: sibling } : undefined;
    });
  },
};
