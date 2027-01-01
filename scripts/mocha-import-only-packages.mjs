/**
 * Let CommonJS test files load packages that export only an `import` entry.
 *
 * `packages/vscode` is CommonJS, so tsx loads its tests through `require()`,
 * and everything they import follows: core's host entry, and through it
 * Gezel's app kit. A `require()` resolves with the `require` and `default`
 * conditions, and a package whose `exports` name only `import` (the app kit
 * through 1.0.0, gezel-capacitor) fails there with ERR_PACKAGE_PATH_NOT_EXPORTED
 * before any test runs. Node 24 can `require()` an ES module, so the only gap is
 * resolution: retry once with the `import` condition. A subpath the package
 * does not export at all still fails, with the same error.
 *
 * Listed in `.mocharc.yml` ahead of the tests. The shipped code never needs it:
 * the desktop bundles the kit into main and the preload, and every other
 * consumer imports it as ESM.
 */

import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const conditions = context.conditions ?? [];
      if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED' || conditions.includes('import')) {
        throw error;
      }
      return nextResolve(specifier, { ...context, conditions: [...conditions, 'import'] });
    }
  },
});
