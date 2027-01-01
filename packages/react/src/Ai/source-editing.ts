/**
 * Squisq's Markdown source-editing helpers, in the shape the engine's picture
 * placement takes (`MarkdownSourceEditing`). They live in the editor package,
 * which the engine does not depend on, so the app hands them over.
 */

import {
  applySourceEditsToText,
  blockInsertionPoint,
  headingDepthForInsertion,
  joinBlockAt,
  normalizeSourceEdits,
} from '@bendyline/squisq-editor-react';
import type { MarkdownSourceEditing } from '@bendyline/docblocks-engine/ai/source-editing';

export const squisqSourceEditing: MarkdownSourceEditing = {
  applySourceEditsToText,
  blockInsertionPoint,
  headingDepthForInsertion,
  joinBlockAt,
  normalizeSourceEdits,
};
