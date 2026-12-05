/**
 * `tsup` with an explicit Node heap ceiling; see build-heap.ts for why. Used
 * by the packages whose declaration build spans several entry directories.
 *
 * Run from a package directory: `tsx ../../scripts/tsup-build.ts [tsup args]`.
 */

import { runWithBuildHeap } from './build-heap.js';

runWithBuildHeap('tsup', 'dist/cli-default.js', process.argv.slice(2));
