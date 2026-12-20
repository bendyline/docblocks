/**
 * `@bendyline/docblocks-react/ai`: the AI pipelines without any UI.
 *
 * Everything in `@bendyline/docblocks-engine/ai`, which holds the pipelines
 * and needs no window, plus what needs the editor or a browser:
 * `illustrateDocument` with Squisq's own source-editing helpers filled in, and
 * Auto-create presentation video (speech synthesis and the video encoder).
 * Prefer the engine package where those two are not needed: it does not bring
 * React or the editor with it.
 *
 * Some pipelines validate Mermaid through `@bendyline/squisq-editor-react`,
 * which expects a DOM: in Node, register one (happy-dom) before calling them.
 */

import {
  illustrateDocument as illustrateWithEditing,
  type IllustrateDocumentOptions as EngineIllustrateDocumentOptions,
  type IllustrateDocumentResult,
  type MarkdownSourceEditing,
} from '@bendyline/docblocks-engine/ai';
import { squisqSourceEditing } from './source-editing.js';

export * from '@bendyline/docblocks-engine/ai';

/** `illustrateDocument`'s options; `editing` defaults to Squisq's helpers. */
export type IllustrateDocumentOptions = Omit<EngineIllustrateDocumentOptions, 'editing'> & {
  readonly editing?: MarkdownSourceEditing;
};

/**
 * Illustrate a document with no one choosing in between: the engine's
 * `illustrateDocument`, placing pictures with Squisq's source-editing helpers
 * unless `editing` says otherwise.
 */
export function illustrateDocument(
  options: IllustrateDocumentOptions,
): Promise<IllustrateDocumentResult> {
  return illustrateWithEditing({ ...options, editing: options.editing ?? squisqSourceEditing });
}

export { squisqSourceEditing };

// Auto-create presentation video: the steps above, run one after another
export {
  AUTO_VIDEO_DENSITY,
  AUTO_VIDEO_MIN_VISUALS,
  AUTO_VIDEO_STEPS,
  AUTO_VIDEO_STEP_LABELS,
  presentationProblem,
  runAutoVideo,
  type AutoVideoDocument,
  type AutoVideoEvent,
  type AutoVideoOptions,
  type AutoVideoPorts,
  type AutoVideoResult,
  type AutoVideoStep,
  type AutoVideoStepReport,
} from '../AutoVideo/auto-video-pipeline.js';
