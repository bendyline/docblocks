/**
 * The engine needs no window. The Mocha suite registers happy-dom for every
 * test, so this starts a separate Node process with no DOM and a resolver
 * that refuses React and the editor, then loads each entry point.
 */

import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineRoot = path.resolve(here, '..');
const UI_PACKAGES =
  /^(react|react-dom)(\/|$)|^@bendyline\/(squisq-editor-react|squisq-react|squisq-video-react|docblocks-react)(\/|$)|^@bendyline\/gezel-app-kit\/react(\/|$)/;

describe('the engine, headless', function () {
  this.timeout(60_000);

  it('loads every entry in plain Node without React, the editor or a DOM', () => {
    const entries = ['src/ai/index.ts', 'src/export/index.ts'].map(
      (entry) => pathToFileURL(path.join(engineRoot, entry)).href,
    );
    const script = `
      import { registerHooks } from 'node:module';
      const refused = ${UI_PACKAGES.toString()};
      registerHooks({
        resolve(specifier, context, next) {
          if (refused.test(specifier)) throw new Error('engine reached ' + specifier);
          return next(specifier, context);
        },
      });
      let exports = 0;
      for (const entry of ${JSON.stringify(entries)}) exports += Object.keys(await import(entry)).length;
      if (typeof document !== 'undefined' || typeof window !== 'undefined') throw new Error('a DOM appeared');
      console.log('exports=' + exports);
    `;
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      { cwd: engineRoot, encoding: 'utf8' },
    );
    expect(run.stderr, run.stderr).not.to.match(/Error/);
    expect(run.status).to.equal(0);
    expect(run.stdout).to.match(/exports=\d+/);
  });

  it('declares no UI package among what it installs', () => {
    const manifest = JSON.parse(readFileSync(path.join(engineRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const installed = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    expect(installed.filter((name) => UI_PACKAGES.test(name))).to.deep.equal([]);
  });
});
