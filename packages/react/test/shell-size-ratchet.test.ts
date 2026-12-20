/**
 * The two files every feature used to grow, held to their current size.
 *
 * DocBlocksShell.tsx and docblocks.css are being taken apart (see
 * docs/architecture/layers.md): controllers move out of the component, and
 * styles move to the owner of what they style. This test fails if either
 * grows. When a change makes one smaller, lower its bound here in the same
 * change so the space cannot be spent again. Raising a bound needs a reason
 * written beside it.
 */

import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const react = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const BOUNDS: readonly { file: string; maxLines: number }[] = [
  { file: 'src/DocBlocksShell/DocBlocksShell.tsx', maxLines: 10_010 },
  // Raised from 14,558: adopting Gezel's app kit (9b3da9c4, written before this
  // ratchet) gave the AI settings, knowledge and Ask rules the kit's `gk-*`
  // selectors beside DocBlocks' own, one per line. Moving the AI panels' rules
  // to their own stylesheet is the way to pay this back.
  { file: 'src/styles/docblocks.css', maxLines: 14_697 },
];

/** Lines as `wc -l` and editors count them. */
function lineCount(file: string): number {
  return (readFileSync(path.join(react, file), 'utf8').match(/\n/g) ?? []).length;
}

describe('shell size ratchet', () => {
  for (const { file, maxLines } of BOUNDS) {
    it(`${path.basename(file)} stays within ${maxLines} lines`, () => {
      const lines = lineCount(file);
      expect(
        lines,
        `${file} has ${lines} lines, over its bound of ${maxLines}. Move code out (a controller, ` +
          `a hook, a component, a stylesheet section) rather than raising the bound.`,
      ).to.be.at.most(maxLines);
    });
  }
});
