/**
 * Squisq's source-editing helpers for engine tests: the same ones the app
 * passes. The editor package is a dev dependency of the engine only.
 */

import {
  applySourceEditsToText,
  blockInsertionPoint,
  headingDepthForInsertion,
  joinBlockAt,
  normalizeSourceEdits,
} from '@bendyline/squisq-editor-react';
import type { MarkdownSourceEditing } from '../../src/ai/source-editing.js';

export const squisqSourceEditing: MarkdownSourceEditing = {
  applySourceEditsToText,
  blockInsertionPoint,
  headingDepthForInsertion,
  joinBlockAt,
  normalizeSourceEdits,
};
