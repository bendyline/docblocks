/** Gezel owns connection, model preparation, and engine lifecycle; DocBlocks owns its host policy. */
import path from 'node:path';
import type { ChatCompletionChunk, GezelApp } from '@bendyline/gezel-app-sdk';
import type {
  DesktopEmbeddingConnection,
  DesktopEmbeddingImages,
  HostOptions,
  HostServiceModule,
  ModelProgress,
} from '@bendyline/gezel-app-sdk/host';
import type { AiKnowledgeAction, AiProgress } from '@bendyline/docblocks/host';
import { buildChatCompletionBody, parseAiChatProgress } from '@bendyline/docblocks/host';
import { AiHostError } from './ai-errors.js';
import type { ProviderImages } from './ai-image-service.js';
import type {
  AiConnectOptions,
  AiConnector,
  AiDetection,
  AiProviderConnection,
  ProviderChatChunk,
  ProviderChatRequest,
} from './ai-service.js';
import { DAMAGED_NATIVE_REASON, type GezelNativeHost } from './gezel-native-host.js';
import { MAS_NATIVE_EXECUTABLES } from './gezel-mas-native.js';
import {
  checkNativePayload,
  pinnedNativeManifest,
  withoutUv,
  type NativeFileManifest,
} from './gezel-staged-native.js';
import {
  gezelKnowledgeState,
  updateGezelKnowledge,
  withGezelKnowledge,
  gezelArticleClient,
  readGezelArticle,
  searchGezelArticles,
} from './gezel-knowledge.js';
import { gezelTurnRunner } from './gezel-turns.js';

type GezelSdkModule = typeof import('@bendyline/gezel-app-sdk');
type GezelHostSdkModule = typeof import('@bendyline/gezel-app-sdk/host');
export const GEZEL_APP_ID = 'docblocks';
export const GEZEL_APP_NAME = 'DocBlocks';
export const GEZEL_SCOPES: readonly string[] = ['openai', 'knowledge'];

export interface AiCredentialStore {
  load(): Promise<string | null>;
  save(token: string): Promise<void>;
  delete(): Promise<void>;
}
export interface GezelConnectorOptions {
  readonly credentials: AiCredentialStore;
  readonly loadSdk?: () => Promise<GezelSdkModule>;
  readonly loadHostSdk?: () => Promise<GezelHostSdkModule>;
  readonly loadService?: () => Promise<HostServiceModule>;
  readonly endpoint?: { readonly baseUrl: string; readonly fetch: typeof fetch };
  readonly home?: string;
  readonly hostInProcess?: boolean;
  readonly hostNative?: GezelNativeHost;
  readonly hostHome?: string;
  /** MAS cannot discover standalone Gezel or borrow its model homes. */
  readonly standalone?: boolean;
  /** Test seam for {@link knowledgeRuntimeInstalled}. */
  readonly knowledgeRuntime?: () => boolean;
  /** Test seam for {@link pinnedNativeManifest}. */
  readonly loadNativeManifest?: () => Promise<NativeFileManifest>;
}

/**
 * Knowledge catalogs in the hosted service need `@huggingface/transformers`, an
 * optional Gezel peer that DocBlocks ships for exactly this. Should a build ever
 * lose it, the service could not embed a query, so it would find no semantic
 * matches, and by design it injects no unranked keyword matches. Enabled
 * catalogs would then add nothing to any request, and the relevance model it
 * offers could never load, so Settings says so instead. A connected Gezel app
 * brings its own runtime and keeps its catalogs.
 */
export const HOSTED_KNOWLEDGE_UNAVAILABLE =
  'Knowledge catalogs aren’t available with the AI built into DocBlocks yet. They require a connected AI app.';

/** Whether the hosted service could load its query embedder; unresolvable means no. */
export function knowledgeRuntimeInstalled(
  resolve: (id: string) => string = (id) => require.resolve(id),
): boolean {
  try {
    resolve('@huggingface/transformers');
    return true;
  } catch (error) {
    // Present but without a CommonJS entry point still counts as installed.
    return (error as { code?: unknown }).code === 'ERR_PACKAGE_PATH_NOT_EXPORTED';
  }
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function toProviderChunk(chunk: ChatCompletionChunk): ProviderChatChunk {
  const progress = parseAiChatProgress(chunk.gezel_progress);
  const choice = chunk.choices[0];
  const reason = choice?.finish_reason ?? null;
  const promptTokens = nonNegativeInteger(chunk.usage?.prompt_tokens);
  const completionTokens = nonNegativeInteger(chunk.usage?.completion_tokens);
  return {
    ...(progress ? { progress } : {}),
    text: typeof choice?.delta?.content === 'string' ? choice.delta.content : '',
    finishReason: reason === 'length' ? 'length' : reason === null ? null : 'stop',
    model: typeof chunk.model === 'string' && chunk.model ? chunk.model : null,
    usage:
      promptTokens !== null && completionTokens !== null
        ? { promptTokens, completionTokens }
        : null,
  };
}
function modelProgress(progress: ModelProgress): AiProgress {
  const { bytesWritten, totalBytes } = progress;
  const percent =
    progress.percent ??
    (bytesWritten !== undefined && totalBytes !== undefined && totalBytes > 0
      ? (bytesWritten / totalBytes) * 100
      : null);
  return { phase: progress.phase, message: progress.message, percent };
}
async function streamFrom(
  app: GezelApp,
  request: ProviderChatRequest,
  signal: AbortSignal,
  knowledge: boolean,
): Promise<AsyncIterable<ProviderChatChunk>> {
  // Workspace passages ground a request even where Gezel offers no catalogs.
  const workspacePassages = request.workspacePassages?.length
    ? request.workspacePassages
    : undefined;
  // A request may opt out, as a transcript tidy that must add nothing does.
  const catalogs = knowledge && request.searchKnowledge !== false;
  const context =
    catalogs || workspacePassages
      ? await withGezelKnowledge(app, request.messages, signal, {
          contextWindow: request.contextWindow,
          maxTokens: request.maxTokens,
          query: request.knowledgeQuery,
          citations: request.knowledgeCitations === true,
          catalogs,
          ...(workspacePassages ? { workspacePassages } : {}),
        })
      : { messages: [...request.messages], knowledge: null };
  // The body is shared with the docbench task pack, so a benchmark sends what this sends.
  const opened = app.chat(
    {
      ...buildChatCompletionBody({ ...request, messages: context.messages }),
      stream: true,
      stream_options: { include_usage: true, include_progress: true },
    },
    { signal },
  );
  const { knowledge: cited } = context;
  if (!cited) {
    const stream = await opened;
    return (async function* () {
      for await (const chunk of stream) yield toProviderChunk(chunk);
    })();
  }
  // Report what was cited at once: loading a large model can take minutes
  // before the stream opens. A failure to open still surfaces when it is read.
  opened.catch(() => undefined);
  return (async function* () {
    yield { knowledge: cited, text: '', finishReason: null, model: null, usage: null };
    for await (const chunk of await opened) yield toProviderChunk(chunk);
  })();
}

/** The aspect ratios DocBlocks offers, all of which Gezel accepts. */
const IMAGE_ASPECTS = new Set(['1:1', '4:3', '3:4', '16:9', '9:16'] as const);
type GezelAspect = NonNullable<Parameters<DesktopEmbeddingImages['generate']>[0]['aspectRatio']>;

function adaptImages(images: DesktopEmbeddingImages): ProviderImages {
  return {
    // A Gezel daemon that predates styles refuses with `styles_unsupported`.
    styles: {
      models: (signal) => images.styles({ signal }),
      async ensure(id, signal) {
        const result = await images.ensureStyle(id, { signal });
        return result.status === 'ready'
          ? { status: 'ready' }
          : { status: 'downloading', jobId: result.jobId };
      },
      ensureEvents: (jobId, signal) => images.styleEnsureEvents(jobId, { signal }),
      cancelEnsure: (jobId) => images.cancelStyleEnsure(jobId),
      remove: (id, signal) => images.removeStyle(id, { signal }),
    },
    access: (signal) => images.access({ signal }),
    requestAccess: (onVerificationCode) => images.requestAccess({ onVerificationCode }),
    models: (signal) => images.models({ signal }),
    async ensure(id, signal) {
      const result = await images.ensure(id, { signal });
      return result.status === 'ready'
        ? { status: 'ready' }
        : { status: 'downloading', jobId: result.jobId };
    },
    ensureEvents: (jobId, signal) => images.ensureEvents(jobId, { signal }),
    cancelEnsure: (jobId) => images.cancelEnsure(jobId),
    remove: (id, signal) => images.remove(id, { signal }),
    generate: (input, { signal, onProgress }) =>
      images.generate(
        {
          prompt: input.prompt,
          ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.aspectRatio && IMAGE_ASPECTS.has(input.aspectRatio as GezelAspect & '1:1')
            ? { aspectRatio: input.aspectRatio as GezelAspect }
            : {}),
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          ...(input.style ? { style: input.style } : {}),
        },
        {
          signal,
          onProgress: (progress) =>
            onProgress({
              phase: progress.phase,
              step: progress.step,
              totalSteps: progress.totalSteps,
              ...(progress.secondsPerStep !== undefined
                ? { secondsPerStep: progress.secondsPerStep }
                : {}),
            }),
        },
      ),
  };
}

/** Article listing and reading, where the installed Gezel app SDK offers them. */
function articleCalls(app: GezelApp): Pick<AiProviderConnection, 'searchArticles' | 'readArticle'> {
  const client = gezelArticleClient(app);
  if (!client) return {};
  return {
    searchArticles: (query, signal) => searchGezelArticles(app, client, query, signal),
    readArticle: (request, signal) => readGezelArticle(client, request, signal),
  };
}

function adaptConnection(
  connection: DesktopEmbeddingConnection,
  knowledgeUnavailable: string | null,
): AiProviderConnection {
  const turns = gezelTurnRunner(connection.app);
  // The hosted service loads whatever it is asked for; only a listed, ready
  // model is one DocBlocks offered.
  const assertHostedModelReady = async (id: string, signal: AbortSignal) => {
    if (connection.mode !== 'hosted') return;
    const model = await connection.models.inspect(id, { signal });
    if (!model || model.availability !== 'available')
      throw new AiHostError(
        'model-unavailable',
        model?.unavailable_reason ?? 'That model is not available in DocBlocks.',
      );
  };
  return {
    mode: connection.mode,
    ...(connection.images ? { images: adaptImages(connection.images) } : {}),
    listModels: () => connection.models.list(),
    ...(knowledgeUnavailable
      ? { knowledgeUnavailable }
      : {
          knowledgeState: (signal: AbortSignal) => gezelKnowledgeState(connection.app, signal),
          updateKnowledge: (action: AiKnowledgeAction, signal: AbortSignal) =>
            updateGezelKnowledge(connection.app, action, signal),
          // As a chat request's passages are found, numbered for citing, so a
          // turn with tools is held to the same relevance bar.
          ...articleCalls(connection.app),
          findKnowledge: async (query: string, signal: AbortSignal) =>
            (
              await withGezelKnowledge(connection.app, [{ role: 'user', content: query }], signal, {
                query,
                citations: true,
              })
            ).knowledge,
        }),
    async prepare(model, onProgress) {
      await connection.models.prepare(model, {
        onProgress: (progress) => onProgress(modelProgress(progress)),
      });
    },
    async installModel(model, signal, onProgress) {
      await connection.models.prepare(model, {
        allowDownload: true,
        signal,
        onProgress: (progress) => onProgress(modelProgress(progress)),
      });
      onProgress({ phase: 'ready', message: 'Model is ready.', percent: 100 });
    },
    async streamChat(request, signal) {
      await assertHostedModelReady(request.model, signal);
      return streamFrom(connection.app, request, signal, knowledgeUnavailable === null);
    },
    async runTurn(request, hooks, signal) {
      await assertHostedModelReady(request.model, signal);
      return turns(request, hooks, signal);
    },
    revoke: () => connection.revoke(),
    close: () => connection.close(),
  };
}

export class GezelConnector implements AiConnector {
  readonly providerName = 'Gezel';
  private sdk: Promise<GezelSdkModule> | null = null;
  private hostSdk: Promise<GezelHostSdkModule> | null = null;
  private service: Promise<HostServiceModule> | null = null;
  constructor(private readonly options: GezelConnectorOptions) {}

  async detect(): Promise<AiDetection> {
    const canHost = this.canHost();
    const unavailable = this.options.hostNative?.unavailableReason;
    const host = { canHost, ...(unavailable ? { hostUnavailableReason: unavailable } : {}) };
    if (this.options.standalone === false)
      return { installed: false, running: false, version: null, ...host };
    if (this.options.endpoint) return { installed: true, running: true, version: null, ...host };
    const result = await (
      await this.module()
    ).detectGezel(this.options.home ? { home: this.options.home } : undefined);
    return {
      installed: result.installed,
      running: result.running,
      version: result.version ?? null,
      ...host,
    };
  }

  async connect(options: AiConnectOptions): Promise<AiProviderConnection> {
    const sdk = await this.hostModule();
    if (typeof sdk.connectDesktopEmbedding !== 'function')
      throw new AiHostError('runtime-missing', 'Update DocBlocks and its AI runtime together.');
    const { credentials, endpoint, home, hostNative } = this.options;
    const connection = await sdk.connectDesktopEmbedding(
      {
        appId: GEZEL_APP_ID,
        appName: GEZEL_APP_NAME,
        knowledge: true,
        // Never part of the first consent: a standalone Gezel grants images
        // later, from Settings. Hosted inference, the Mac App Store build's
        // only kind, renders with the bundled sd.cpp engine and needs no grant.
        images: true,
        approvalTimeoutSec: 300,
        hostWhenRefused: true,
        ...(this.options.standalone === false ? { adoptUserDaemon: false } : {}),
        tokenStorage: {
          load: () => credentials.load(),
          save: (_appId, token) => credentials.save(token),
          delete: () => credentials.delete(),
        },
        ...(options.onVerificationCode ? { onVerificationCode: options.onVerificationCode } : {}),
        ...(endpoint
          ? { baseUrl: endpoint.baseUrl, fetch: endpoint.fetch }
          : home
            ? { daemon: { home } }
            : {}),
        ...(this.canHost() ? { host: this.hostOptions() } : {}),
        ...(hostNative?.macAppStore ? { hostedEngines: ['llama-cpp'] } : {}),
      },
      { interactive: options.interactive },
    );
    const knowledgeRuntime = this.options.knowledgeRuntime ?? knowledgeRuntimeInstalled;
    return adaptConnection(
      connection,
      connection.mode === 'hosted' && !knowledgeRuntime() ? HOSTED_KNOWLEDGE_UNAVAILABLE : null,
    );
  }

  forget(): Promise<void> {
    return this.options.credentials.delete();
  }
  private canHost(): boolean {
    return this.options.hostInProcess === true && this.options.hostNative?.canHost !== false;
  }

  private hostOptions(): HostOptions {
    const { home, hostHome, hostNative, standalone } = this.options;
    const nativeBinDir = hostNative?.nativeBinDir;
    return {
      ...(nativeBinDir ? { nativeBinDir } : {}),
      ...(hostNative ? { distributionProfile: hostNative.distributionProfile } : {}),
      ...(hostHome
        ? { home: hostHome }
        : home
          ? { home: path.join(home, 'apps', GEZEL_APP_ID) }
          : {}),
      ...(standalone === false
        ? { readOnlyModelHomes: [] }
        : home
          ? { readOnlyModelHomes: [home] }
          : {}),
      serviceModule: {
        startService: async (input) => (await this.serviceModule()).startService(input),
        verifyNativeBinaries: async (input) => {
          if (
            !hostNative ||
            !nativeBinDir ||
            input.candidates.length !== 1 ||
            input.candidates[0] !== nativeBinDir
          )
            return {
              reused: false,
              reason: 'Only the configured bundled native payload may be verified.',
            };
          // Only that this is the expected release, complete. The operating
          // system's code signing protects the installed app; packaging
          // verifies hashes and signatures (see checkNativePayload).
          try {
            const pins = await (this.options.loadNativeManifest ?? pinnedNativeManifest)();
            await checkNativePayload(nativeBinDir, {
              release: pins.release,
              ...(hostNative.macAppStore
                ? { executables: MAS_NATIVE_EXECUTABLES }
                : { manifest: hostNative.stagedWithoutUv ? withoutUv(pins) : pins }),
            });
            return {
              reused: true,
              reason: `Bundled native release ${pins.release} is complete.`,
              nativeBinDir,
            };
          } catch (error) {
            throw new AiHostError(
              'runtime-missing',
              hostNative.damagedPayloadReason ?? DAMAGED_NATIVE_REASON,
              error instanceof Error ? error.message : String(error),
            );
          }
        },
      },
    };
  }
  private module(): Promise<GezelSdkModule> {
    this.sdk ??= (this.options.loadSdk?.() ?? import('@bendyline/gezel-app-sdk')).catch(
      (error: unknown) => {
        this.sdk = null;
        throw error;
      },
    );
    return this.sdk;
  }
  private hostModule(): Promise<GezelHostSdkModule> {
    this.hostSdk ??= (
      this.options.loadHostSdk?.() ?? import('@bendyline/gezel-app-sdk/host')
    ).catch((error: unknown) => {
      this.hostSdk = null;
      throw error;
    });
    return this.hostSdk;
  }
  private serviceModule(): Promise<HostServiceModule> {
    this.service ??= (this.options.loadService?.() ?? import('@bendyline/gezel-inference')).catch(
      (error: unknown) => {
        this.service = null;
        throw error;
      },
    );
    return this.service;
  }
}
