import { expect } from 'chai';
import { build, type Plugin } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { workerSafeDependencyBuilds } from '../../../scripts/vite-worker-builds.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** Bundle a micromark-style import as Vite's dev pre-bundle does: browser conditions. */
async function bundleEntityDecoder(plugins: Plugin[]): Promise<string> {
  const result = await build({
    stdin: {
      contents:
        "import { decodeNamedCharacterReference } from 'decode-named-character-reference';\n" +
        "export const amp = decodeNamedCharacterReference('amp');\n",
      resolveDir: ROOT,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    plugins,
  });
  return result.outputFiles[0]!.text;
}

describe('workerSafeDependencyBuilds', () => {
  it('starts from a browser resolution that picks the DOM-only build', async () => {
    // Guards the test below: were the package to drop its DOM build, it would pass vacuously.
    const code = await bundleEntityDecoder([]);
    expect(code).to.contain('document.createElement');
  });

  it('pre-bundles the worker build, which decodes without a DOM', async () => {
    // The dev server's workers share this pre-bundle; a DOM build there makes
    // every Markdown parse in the workspace-index worker throw.
    const code = await bundleEntityDecoder([workerSafeDependencyBuilds()]);
    expect(code).not.to.contain('document.');
    expect(code).to.contain('AElig');
  });
});
