/**
 * `vite build` with an explicit Node heap ceiling; see build-heap.ts for why.
 *
 * Run from a package directory: `tsx ../../scripts/vite-build.ts [vite build args]`.
 */

import { runWithBuildHeap } from './build-heap.js';

runWithBuildHeap('vite', 'bin/vite.js', ['build', ...process.argv.slice(2)]);
