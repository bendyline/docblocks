/**
 * One chat request run to completion. Every multi-call AI pipeline (pictures,
 * study aids, slide wording, the headless review) awaits each call's `done`
 * before starting the next: a local model serves one request at a time
 * anyway, and the mobile host refuses a second operation until the first has
 * released its lock, which it does only after delivering `done`.
 *
 * Kept free of editor imports so headless callers (the docbench task pack)
 * can use it without loading the editor.
 */

import type { DocBlocksHostAiAPI } from '@bendyline/docblocks/host';

export { chatOnce, type ChatOutcome } from '@bendyline/gezel-app-kit';

export type ChatApi = Pick<DocBlocksHostAiAPI, 'chat'>;

/**
 * What a person can do about a reply that could not be used. These failures
 * come mostly from small models, and the reason a reply was refused is written
 * for the model that will be asked again, not for the person.
 */
export const TRY_AGAIN = 'Try again; a larger model may do better.';
