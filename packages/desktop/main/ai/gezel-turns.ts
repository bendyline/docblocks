/**
 * Tool turns through Gezel: its engine runs every round of the model, and each
 * tool call comes back here to be run by the renderer that asked for the turn.
 *
 * What surrounds the call is shared with the phone (`providerTurnRunner` in
 * core). The call itself is typed here against the pinned SDK, so a change to
 * Gezel's turn contract fails the typecheck rather than a turn at run time.
 * Whether a model can run one is still the provider's to say (`tool_loop` in
 * its model list): an installed Gezel older than this SDK lists none, and Ask
 * stays a plain chat.
 */
import { providerTurnRunner, type ProviderTurnRunner } from '@bendyline/docblocks/host';
import type { GezelApp } from '@bendyline/gezel-app-sdk';

/** The one SDK call a turn needs. */
export type GezelTurnClient = Pick<GezelApp, 'runTurn'>;

/** A turn runner over Gezel's app client. */
export function gezelTurnRunner(client: GezelTurnClient): ProviderTurnRunner {
  return providerTurnRunner((input, options) => client.runTurn(input, options));
}
