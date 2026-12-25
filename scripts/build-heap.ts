/**
 * Run a build tool's CLI with an explicit Node heap ceiling.
 *
 * Every surface bundles the full editor, and a production `vite build` of it
 * keeps close to 2 GiB live. tsup's declaration pass gets there too: its DTS
 * plugin creates a separate TypeScript program for each directory that holds
 * an entry, and each one loads Squisq's type definitions again. Both are over
 * the default heap Node chooses on machines with less than ~16 GiB of RAM
 * (macOS CI runners and 8 GiB laptops), where the build dies with "JavaScript
 * heap out of memory". 4 GiB is what Node already picks on larger machines, so
 * this only removes the difference between hosts. The flag also reaches
 * tsup's DTS worker thread. An explicit `--max-old-space-size` in NODE_OPTIONS
 * wins.
 */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const HEAP_MIB = 4096;

/**
 * Run `binPath` of `packageName`, resolved from the package directory the
 * script runs in, and exit with its status.
 */
export function runWithBuildHeap(
  packageName: string,
  binPath: string,
  args: readonly string[],
): never {
  const require = createRequire(path.join(process.cwd(), 'package.json'));
  const cli = path.join(path.dirname(require.resolve(`${packageName}/package.json`)), binPath);
  const heapArgs = /--max-old-space-size=/u.test(process.env.NODE_OPTIONS ?? '')
    ? []
    : [`--max-old-space-size=${String(HEAP_MIB)}`];

  const result = spawnSync(process.execPath, [...heapArgs, cli, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
