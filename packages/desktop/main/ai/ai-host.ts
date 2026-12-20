/**
 * DocBlocks' AI host: the app kit's host over Gezel, in DocBlocks' words.
 *
 * The kit owns the state machine (one connection, the person's preferences,
 * every request in flight) and the three rules it keeps: opt-out starts
 * nothing, only a gesture can prompt, every operation ends exactly once.
 * DocBlocks supplies what is its own: how errors read, which models it
 * recommends, the request body docbench measures, the device check behind its
 * AI suggestion, and the image surface its image service reads.
 */

import {
  WORKSPACE_KNOWLEDGE_NAME,
  buildChatCompletionBody,
  providerModelDocbench,
  reportDiagnostic,
} from '@bendyline/docblocks/host';
import type { AiChatPurpose, AiDeviceFit, AiPreferences } from '@bendyline/docblocks/host';
import {
  createKitHost,
  type ErrorWording,
  type KitConnector,
  type KitHost,
  type KitHostOptions,
  type KitPreferenceStore,
  type ModelPolicy,
} from '@bendyline/gezel-app-kit/host';

import { createAiDeviceProbe } from './ai-device.js';
import type { ProviderImages } from './ai-image-service.js';
import { adaptImages, type GezelAiConnection } from './gezel-connector.js';

export const DEFAULT_AI_PREFERENCES: AiPreferences = Object.freeze({
  enabled: false,
  model: null,
  reviewMode: 'explicit',
});

/** Where DocBlocks' sentences differ from the kit's, which already name DocBlocks. */
export const DOCBLOCKS_AI_WORDING: ErrorWording = {
  appName: 'DocBlocks',
  messages: {
    'invalid-request':
      'DocBlocks could not send this to the AI because of a problem in DocBlocks itself, not your model or settings. Use Report issue to let us know.',
  },
  providerSentences: {
    tool_loop_not_supported:
      'The selected model cannot read and work on your notes. Choose another model in Settings.',
    tool_surface_too_large:
      'The selected model has too little room to work on your notes. Choose a model that can read more.',
  },
};

/**
 * Nanbeige 4.2 (3B) tops the phone ranking on a 6 GB iPhone by docbench and
 * download size, then fails to run there; it stays in the picker, never the
 * one-tap recommendation (see `sortModelDownloads` in core). Apple's model,
 * which Gezel does not rate, reads as DocBlocks measured it.
 */
const NEVER_RECOMMENDED = /nanbeige/i;
export const DOCBLOCKS_MODEL_POLICY: ModelPolicy = {
  ranking: 'docbench',
  neverRecommend: ({ id, label }) => NEVER_RECOMMENDED.test(id) || NEVER_RECOMMENDED.test(label),
  docbenchFor: (id) => providerModelDocbench({ id }),
};

export interface DocBlocksAiHost extends KitHost<GezelAiConnection> {
  /**
   * Whether this computer is worth suggesting AI on. Measured once, without
   * the provider, so it answers while AI is off.
   */
  deviceFit(): Promise<AiDeviceFit>;
  /**
   * The ready connection's image surface. The image service reads it on every
   * call, so it follows the live connection and never reaches the host's
   * failure handling.
   */
  imageProvider(): ProviderImages | null;
}

export interface DocBlocksAiHostOptions extends Partial<
  Omit<KitHostOptions<GezelAiConnection>, 'connector' | 'preferences'>
> {
  readonly connector: KitConnector<GezelAiConnection>;
  readonly preferences: KitPreferenceStore;
  /** How well this computer could run a local model; measured without the provider. */
  readonly deviceFit?: () => Promise<AiDeviceFit>;
}

export function createDocBlocksAiHost(options: DocBlocksAiHostOptions): DocBlocksAiHost {
  const { connector, preferences, deviceFit, ...overrides } = options;
  const host = createKitHost<GezelAiConnection>({
    connector,
    preferences,
    wording: DOCBLOCKS_AI_WORDING,
    models: DOCBLOCKS_MODEL_POLICY,
    // The body the docbench task pack sends, so a benchmark measures exactly
    // the request a person's editor makes.
    chatBody: (input) =>
      buildChatCompletionBody({ ...input, purpose: input.purpose as AiChatPurpose | undefined }),
    workspaceName: WORKSPACE_KNOWLEDGE_NAME,
    // The interface shows only the sentence; the provider's reason is for logs.
    log: (message) => reportDiagnostic('warn', 'ai', message),
    ...overrides,
  });
  const measure = deviceFit ?? createAiDeviceProbe();
  return Object.assign(host, {
    deviceFit: () => measure(),
    imageProvider(): ProviderImages | null {
      const images = host.currentConnection()?.images;
      return images ? adaptImages(images) : null;
    },
  });
}
