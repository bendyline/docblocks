import {
  AI_WIRE_LIMITS,
  aiDeviceFit,
  knowledgeChatEvent,
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  WORKSPACE_KNOWLEDGE_NAME,
  withWorkspaceCatalogId,
  parseAiChatProgress,
  parseAiChatRequest,
  parseAiPreferences,
  parseAiPreferencesPatch,
  parseAiTurnRequest,
  parseAiTurnToolResult,
  providerModelToolTurns,
  providerTurnPartialTranscript,
  providerTurnRunner,
  type AiChatCompletion,
  type AiChatEvent,
  type AiDeviceFit,
  type AiModelInfo,
  type AiPreferences,
  type AiResult,
  type AiStatus,
  type AiTurnCompletion,
  type AiTurnEvent,
  type AiTurnToolCallPayload,
  type AiTurnToolResult,
  type DocBlocksHostAiAPI,
  type ProviderTurnEvent,
} from '@bendyline/docblocks/host';
import {
  abortableDelay,
  createEmbedding,
  knowledgeContext,
  type ChatMessage,
  type EmbeddingConnection,
  type ModelDescriptor,
} from '@bendyline/gezel-app-sdk/browser';
import { downloadChoices, modelChoices } from './models';
import {
  aiError,
  checkCancelled,
  downloadFailure,
  failure,
  interruptedDownload,
  MobileAiError,
  nativeBusy,
  notify,
} from './errors';

export interface MobileAiOptions {
  load(): Promise<EmbeddingConnection>;
  readPreferences(): unknown;
  writePreferences(preferences: AiPreferences): void;
  /** Longest wait for the next delta or progress event before a chat times out. */
  requestTimeoutMs?: number;
  /** Waits before each retry of an interrupted download that saved no new bytes. */
  downloadRetryDelaysMs?: readonly number[];
  /** Waits before each retry of a call native refused while a model change held it. */
  busyRetryDelaysMs?: readonly number[];
  /** Waits before each new look at a chosen model native briefly refused on start. */
  heldRetryDelaysMs?: readonly number[];
  /**
   * The device's memory, read without starting a model, or null when the
   * runtime does not report it. Decides whether to suggest AI while it is off.
   */
  deviceMemoryBytes?(): Promise<number | null>;
}
const defaults: AiPreferences = { enabled: false, model: null, reviewMode: 'explicit' };
const provider = { name: 'Gezel', version: '0.1.0', mode: 'hosted' as const };
// The Android build excludes ML Kit (android/app/build.gradle). Gezel still
// reports its provider, as unavailable, so DocBlocks never offers it.
const excludedProviders = new Set(['android-mlkit']);
// About a minute of trying while the network is gone; long enough to ride out
// a Wi-Fi to cellular handoff or a brief dead zone.
const downloadRetryDelaysMs = [2_000, 5_000, 10_000, 20_000, 30_000];
// Starting or resuming a download holds native admission while it checks the
// saved bytes, which can take a while for a multi-gigabyte model.
const busyRetryDelaysMs = [500, 1_000, 2_000, 4_000, 8_000, 15_000];
// The page can see the app return before iOS marks it active, and native
// refuses downloaded models until then ("Reopen the app to use on-device
// AI."). A start in that gap must look again, not report that no model is
// installed.
const heldRetryDelaysMs = [250, 500, 1_000, 2_000];
const tookTooLong = () =>
  new MobileAiError(
    'timeout',
    'The on-device model took too long. Try a shorter selection or a smaller model.',
  );
const offered = (id: string) => !excludedProviders.has(id.split(':')[0]);
/** Resolves once `promise` settles or `signal` aborts; the caller checks which. */
function settledOrAborted(promise: Promise<void>, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
    void promise.then(done);
  });
}
async function pause(ms: number, signal: AbortSignal) {
  // abortableDelay throws synchronously once aborted, and rejects with the bare abort reason.
  checkCancelled(signal);
  await abortableDelay(ms, signal).catch(() => checkCancelled(signal));
}
/** Catalog names label a request's sources; reading them once per interval keeps chats quick. */
const CATALOG_NAMES_MS = 30_000;
/**
 * `messages` with every system message folded into one leading message, as
 * Gezel's desktop server folds them. Knowledge passages arrive as a system
 * message ahead of the request's own, and the phone plugin, like Qwen's chat
 * template, refuses a system message anywhere but first ("Invalid conversation").
 */
export function foldSystemMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const systems: string[] = [];
  const rest: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system' && typeof message.content === 'string')
      systems.push(message.content);
    else rest.push(message);
  }
  return systems.length > 0
    ? [{ role: 'system', content: systems.join('\n\n') }, ...rest]
    : [...messages];
}

export function createMobileAi(options: MobileAiOptions) {
  let preferences = parseAiPreferences(options.readPreferences()) ?? defaults;
  // Measured once: a phone's memory does not change while the app runs.
  let deviceFit: Promise<AiDeviceFit> | undefined;
  let status: AiStatus = {
    kind: 'unavailable',
    reason: preferences.enabled ? 'disconnected' : 'opt-out',
  };
  const listeners = new Set<(status: AiStatus) => void>();
  let descriptors: ModelDescriptor[] = [];
  let choices: AiModelInfo[] = [];
  let suspended = false;
  // Native Gezel runs one conversation at a time and admits a download only
  // between conversations, but a download under way never blocks a conversation.
  let chat: { controller: AbortController; finished: Promise<void>; finish(): void } | undefined;
  let install: AbortController | undefined;
  // Every chat and download, including chats still waiting their turn.
  const operations = new Set<AbortController>();
  const abortAll = () => {
    for (const controller of operations) controller.abort();
  };
  let catalogs: { at: number; names: Map<string, string>; enabled: boolean } | undefined;
  const rememberCatalogs = (list: readonly { id: string; name: string; enabled: boolean }[]) =>
    (catalogs = {
      at: Date.now(),
      names: new Map(list.map((catalog) => [catalog.id, catalog.name])),
      enabled: list.some((catalog) => catalog.enabled),
    });
  const update = (next: AiStatus) => {
    status = next;
    for (const listener of listeners) notify(listener, next);
  };
  const checking: AiStatus = {
    kind: 'connecting',
    step: 'preparing-model',
    verificationCode: null,
    progress: { phase: 'runtime', message: 'Checking on-device models…', percent: null },
  };
  const embedding = createEmbedding({
    connect: options.load,
    onState: (state) => {
      if (state === 'connecting') update(checking);
    },
  });
  // Gezel starts disabled; setting saved opt-in performs no native work.
  void embedding.setEnabled(preferences.enabled);
  // Tool turns, as the desktop runs them: Gezel's phone runtime runs every
  // round of the model in the app's engine and hands each tool call back.
  const runProviderTurn = providerTurnRunner((input, turnOptions) =>
    embedding.runTurn(input, turnOptions),
  );
  const ready = () => {
    if (preferences.enabled && !suspended && embedding.state === 'ready')
      update({
        kind: 'ready',
        provider,
        model: choices.find((model) => model.isDefault) ?? null,
        activeRequests: chat ? 1 : 0,
      });
  };
  async function list() {
    const models = (await embedding.models.list()).filter((model) => offered(model.id));
    descriptors = models;
    choices = modelChoices(models, preferences.model);
    return models;
  }
  async function refresh() {
    const models = await list();
    ready();
    return models;
  }
  /** Native lists the person's chosen downloaded model but refuses it for now. */
  const chosenModelHeld = () => {
    const id = preferences.model;
    return (
      id !== null &&
      descriptors.some(
        (model) =>
          (model.id === id || model.aliases?.includes(id) === true) &&
          model.preparation === 'app-download' &&
          model.availability !== 'available',
      )
    );
  };
  /** Bumped by each start, so an earlier start's waits end without publishing. */
  let starts = 0;
  async function start(): Promise<AiResult<AiStatus>> {
    const current = ++starts;
    const superseded = () => current !== starts || !preferences.enabled || suspended;
    try {
      await list();
      // Ready with no model reads as "nothing installed", so a chosen model
      // native refuses at start gets a few more looks before that is said.
      for (const delay of options.heldRetryDelaysMs ?? heldRetryDelaysMs) {
        if (superseded() || !chosenModelHeld()) break;
        update(checking);
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (superseded()) break;
        await list();
      }
      if (current === starts) ready();
      return { ok: true, value: status };
    } catch (error) {
      if (preferences.enabled && !suspended)
        update({ kind: 'error', error: aiError(error), retryable: true });
      return failure(error);
    }
  }
  /** Waits out running conversations, calling `waiting` before each wait. */
  async function afterChats(signal: AbortSignal, waiting: () => void) {
    while (chat && !signal.aborted) {
      waiting();
      await settledOrAborted(chat.finished, signal);
    }
    checkCancelled(signal);
  }
  /** A chat waits its turn rather than failing; each starts once the one before it ends. */
  async function reserveChat(controller: AbortController, waiting: () => void) {
    await afterChats(controller.signal, waiting);
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    chat = { controller, finished, finish };
  }
  const reserveInstall = (controller: AbortController) => {
    if (install)
      throw new MobileAiError(
        'rate-limited',
        'Another model is already downloading. Try again when it finishes.',
      );
    install = controller;
  };
  const release = (controller: AbortController) => {
    operations.delete(controller);
    if (chat?.controller === controller) {
      chat.finish();
      chat = undefined;
    }
    if (install === controller) install = undefined;
    ready();
  };
  const ai: DocBlocksHostAiAPI = {
    knowledge: {
      async state() {
        try {
          const { catalogs: list, improvement } = await embedding.knowledge.state();
          rememberCatalogs(list);
          return {
            ok: true,
            value: {
              catalogs: list,
              improvement: improvement
                ? { downloadBytes: improvement.downloadBytes, downloading: improvement.downloading }
                : null,
            },
          };
        } catch (error) {
          return failure(error);
        }
      },
      async update(action) {
        try {
          // Enabling or disabling changes what the next request may cite.
          catalogs = undefined;
          await embedding.knowledge.update(
            action.action === 'improve' ? { action: 'prepare-reranker' } : action,
          );
          // A catalog in use finds next to nothing until the model that judges
          // its passages is installed, so that download starts with the catalog
          // (as on the desktop: gezel-knowledge.ts). A refusal leaves the
          // catalog change standing; Settings then offers the download again.
          if (action.action === 'install' || action.action === 'enable') {
            await embedding.knowledge.update({ action: 'prepare-reranker' }).catch(() => undefined);
          }
          return { ok: true, value: null };
        } catch (error) {
          return failure(error);
        }
      },
    },
    providerInstalled: async () => false,
    deviceFit: () =>
      (deviceFit ??= (options.deviceMemoryBytes?.() ?? Promise.resolve(null)).then(
        (bytes) => aiDeviceFit('mobile', bytes),
        () => aiDeviceFit('mobile', null),
      )),
    status: async () => {
      if (preferences.enabled && !suspended) {
        if (embedding.state !== 'ready') await start();
        // "No model" may be a list taken while native briefly refused the
        // chosen one; a fresh list costs little and keeps that from sticking.
        else if (status.kind === 'ready' && !status.model) await refresh().catch(() => undefined);
      }
      return status;
    },
    onStatus: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getPreferences: async () => ({ ...preferences }),
    async setPreferences(raw) {
      const patch = parseAiPreferencesPatch(raw);
      if (!patch) throw new TypeError('Invalid AI preferences.');
      const next = { ...preferences, ...patch };
      options.writePreferences(next);
      preferences = next;
      if (!next.enabled) {
        abortAll();
        choices = [];
        descriptors = [];
        update({ kind: 'unavailable', reason: 'opt-out' });
      }
      await embedding.setEnabled(next.enabled);
      if (next.enabled && !suspended) await start();
      return { ...preferences };
    },
    connect: start,
    disconnect: async () => {
      try {
        abortAll();
        await embedding.setEnabled(false);
        await embedding.setEnabled(preferences.enabled);
        if (preferences.enabled && !suspended) await start();
        return { ok: true, value: null };
      } catch (error) {
        return failure(error);
      }
    },
    async models() {
      try {
        await refresh();
        return { ok: true, value: choices };
      } catch (error) {
        return failure(error);
      }
    },
    async availableModels() {
      try {
        const models = await refresh();
        return {
          ok: true,
          value: downloadChoices(models),
        };
      } catch (error) {
        return failure(error);
      }
    },
    installModel(id, onProgress) {
      const controller = new AbortController();
      operations.add(controller);
      const done = (async (): Promise<AiResult<AiModelInfo>> => {
        try {
          reserveInstall(controller);
          if (!offered(id))
            throw new MobileAiError(
              'model-unavailable',
              'This model is not available in DocBlocks.',
            );
          let percent: number | null = null;
          let bytes = 0,
            saved = 0,
            stalled = 0,
            busy = 0;
          let installed: ModelDescriptor;
          while (true) {
            try {
              // Native starts or resumes a download only between conversations.
              await afterChats(controller.signal, () =>
                notify(onProgress, {
                  phase: 'waiting',
                  message: 'Waiting for the current AI request to finish…',
                  percent,
                }),
              );
              installed = await embedding.models.prepare(id, {
                allowDownload: true,
                signal: controller.signal,
                onProgress: (event) => {
                  if (event.bytesWritten !== undefined) bytes = Math.max(bytes, event.bytesWritten);
                  percent =
                    event.percent ??
                    (event.totalBytes && event.bytesWritten !== undefined
                      ? (100 * event.bytesWritten) / event.totalBytes
                      : null);
                  notify(onProgress, { phase: event.phase, message: event.message, percent });
                },
              });
              break;
            } catch (error) {
              if (nativeBusy(error) && !controller.signal.aborted) {
                // A chat that began after the wait above: the loop waits it out.
                if (chat) continue;
                const delay = (options.busyRetryDelaysMs ?? busyRetryDelaysMs)[busy++];
                if (delay !== undefined) {
                  await pause(delay, controller.signal);
                  continue;
                }
              }
              // Preparing again resumes from the saved bytes, so only attempts
              // that saved nothing new spend the retry budget.
              if (bytes > saved) {
                saved = bytes;
                stalled = 0;
              }
              const delay = (options.downloadRetryDelaysMs ?? downloadRetryDelaysMs)[stalled++];
              if (controller.signal.aborted || delay === undefined || !interruptedDownload(error))
                throw error;
              notify(onProgress, {
                phase: 'retrying',
                message: `Download interrupted. Trying again in ${Math.max(1, Math.round(delay / 1000))} seconds…`,
                percent,
              });
              await pause(delay, controller.signal);
            }
          }
          await refresh();
          checkCancelled(controller.signal);
          const model = choices.find((entry) => entry.id === installed.id);
          if (!model)
            throw new MobileAiError(
              'model-unavailable',
              'The installed model is not ready on this device.',
            );
          return { ok: true, value: model };
        } catch (error) {
          return { ok: false, error: downloadFailure(error) };
        } finally {
          release(controller);
        }
      })();
      return { done, cancel: () => controller.abort() };
    },
    chat(raw, onEvent) {
      const controller = new AbortController();
      let text = '',
        modelId = '';
      let timedOut = false;
      const emit = (event: AiChatEvent) => notify(onEvent, event);
      const cancelled = (): AiChatCompletion => ({
        text,
        model: modelId,
        finishReason: 'cancelled',
        usage: null,
      });
      const queued = () =>
        emit({
          kind: 'progress',
          progress: { phase: 'queued', percent: null, outputTokens: null, tokensPerSecond: null },
        });
      operations.add(controller);
      const done = (async (): Promise<AiResult<AiChatCompletion>> => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const request = parseAiChatRequest(raw);
          if (!request)
            throw new MobileAiError('budget-exceeded', 'This AI request is invalid or too large.');
          await reserveChat(controller, queued);
          await refresh();
          checkCancelled(controller.signal);
          modelId =
            request.model ??
            preferences.model ??
            choices.find((model) => model.isDefault)?.id ??
            '';
          const model = descriptors.find(
            (entry) => entry.id === modelId || entry.aliases?.includes(modelId),
          );
          if (!model || model.availability !== 'available')
            throw new MobileAiError(
              'model-unavailable',
              model?.unavailable_reason ??
                'Choose an available on-device model in Settings → AI assistance.',
            );
          // A stall limit, not a total: a long reply on a phone or iPad streams
          // for minutes, and a flat limit cut healthy drafts off mid-sentence.
          // Each delta or progress event re-arms it, as desktop's watchdog does.
          const arm = () => {
            clearTimeout(timeout);
            timeout = setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, options.requestTimeoutMs ?? 180_000);
          };
          arm();
          const maxTokens = Math.min(
            request.maxTokens ??
              (request.purpose === 'write'
                ? (model.default_output_tokens ?? model.max_output_tokens ?? 2048)
                : 512),
            model.max_output_tokens ?? 2048,
            Math.max(1, (model.context_window ?? 4096) - 1),
          );
          // Reference passages from enabled catalogs and the person's workspace;
          // retrieval never fails the request. A request may opt out, as a
          // transcript tidy that must add nothing does: it is sent as written.
          // Workspace passages go to Gezel as candidates, which take turns
          // with catalog passages (phones have no relevance model) and still
          // ground the request when no catalog is on or catalog search fails.
          const workspace = request.workspacePassages?.length
            ? request.workspacePassages
            : undefined;
          const context =
            request.searchKnowledge === false
              ? null
              : await knowledgeContext(embedding.knowledge, request.messages, {
                  signal: controller.signal,
                  contextWindow: model.context_window ?? null,
                  maxOutputTokens: maxTokens,
                  maxPromptCharacters: AI_WIRE_LIMITS.promptCharacters,
                  maxMessages: AI_WIRE_LIMITS.messageEntries,
                  ...(request.knowledgeCitations ? { citations: 'numbered' as const } : {}),
                  ...(request.knowledgeQuery?.trim() ? { query: request.knowledgeQuery } : {}),
                  ...(workspace ? { candidates: workspace } : {}),
                });
          checkCancelled(controller.signal);
          if (context) {
            const cited = withWorkspaceCatalogId(context.passages);
            // Names label the cited sources; whether any catalog is on labels the rest.
            if (
              !catalogs ||
              Date.now() - catalogs.at > CATALOG_NAMES_MS ||
              cited.some(
                (passage) =>
                  passage.catalogId !== WORKSPACE_KNOWLEDGE_CATALOG_ID &&
                  !catalogs?.names.has(passage.catalogId),
              )
            )
              await embedding.knowledge
                .state({ signal: controller.signal })
                .then(({ catalogs: list }) => rememberCatalogs(list))
                .catch(() => undefined);
            const names = new Map(catalogs?.names ?? []);
            if (workspace) names.set(WORKSPACE_KNOWLEDGE_CATALOG_ID, WORKSPACE_KNOWLEDGE_NAME);
            const knowledge = knowledgeChatEvent(
              context.status,
              cited,
              names,
              context.status === 'used' || catalogs?.enabled === true || workspace !== undefined,
            );
            if (knowledge) emit({ kind: 'knowledge', knowledge });
          }
          const messages = context?.messages ?? request.messages;
          const stream = () =>
            embedding.streamText(
              {
                model: model.id,
                messages: foldSystemMessages(messages),
                maxTokens,
                // Sampling support comes from inventory, never a host/provider-name test.
                ...(model.supported_options?.includes('temperature') &&
                request.temperature !== undefined
                  ? { temperature: request.temperature }
                  : {}),
                // Native replies are capped at 4K tokens; leave that budget for
                // the editor's answer instead of an invisible thinking phase.
                ...(model.supported_options?.includes('reasoning_effort')
                  ? { reasoningEffort: 'none' }
                  : {}),
              },
              {
                signal: controller.signal,
                maxCharacters: Math.min(AI_WIRE_LIMITS.completionCharacters, 4 * 1024 * 1024),
                onEvent: (event) => {
                  if (event.type === 'delta') {
                    text += event.text;
                    emit({ kind: 'delta', text: event.text });
                  }
                  if (event.type === 'progress') {
                    const progress = parseAiChatProgress(event.progress);
                    if (progress) emit({ kind: 'progress', progress });
                  }
                  if (
                    (event.type === 'delta' || event.type === 'progress') &&
                    !controller.signal.aborted
                  )
                    arm();
                },
              },
            );
          let result: Awaited<ReturnType<typeof stream>>;
          for (let busy = 0; ; busy++) {
            try {
              result = await stream();
              break;
            } catch (error) {
              // Native refuses a conversation while a download starts or
              // resumes; nothing has streamed yet, so wait and ask again.
              const delay = (options.busyRetryDelaysMs ?? busyRetryDelaysMs)[busy];
              if (text || controller.signal.aborted || delay === undefined || !nativeBusy(error))
                throw error;
              queued();
              await pause(delay, controller.signal);
            }
          }
          if (timedOut) throw tookTooLong();
          if (!result.text.trim() && !result.cancelled)
            throw new MobileAiError(
              result.finishReason === 'length' ? 'budget-exceeded' : 'provider-unavailable',
              'The model did not produce an answer. Try a shorter prompt or a different model.',
            );
          const value: AiChatCompletion = {
            text: result.text,
            model: result.model,
            finishReason: result.cancelled
              ? 'cancelled'
              : result.finishReason === 'length'
                ? 'length'
                : 'stop',
            usage: result.usage
              ? {
                  promptTokens: result.usage.prompt_tokens,
                  completionTokens: result.usage.completion_tokens,
                }
              : null,
          };
          emit({ kind: 'done', completion: value });
          return { ok: true, value };
        } catch (error) {
          if (controller.signal.aborted && !timedOut) {
            const value = cancelled();
            emit({ kind: 'done', completion: value });
            return { ok: true, value };
          }
          // Timing out aborts whatever step was running, including a wait to retry.
          const problem = aiError(timedOut ? tookTooLong() : error);
          emit({ kind: 'error', error: problem });
          return { ok: false, error: problem };
        } finally {
          clearTimeout(timeout);
          release(controller);
        }
      })();
      return { done, cancel: () => controller.abort() };
    },
    runTurn(raw, handlers) {
      const controller = new AbortController();
      // Why the turn was stopped, when this host stopped it.
      let ending: 'caller' | 'timeout' | null = null;
      let modelId = '';
      const emit = (event: AiTurnEvent) => notify(handlers.onEvent, event);
      const queued = () =>
        emit({
          kind: 'progress',
          progress: { phase: 'queued', percent: null, outputTokens: null, tokensPerSecond: null },
        });
      operations.add(controller);
      const done = (async (): Promise<AiResult<AiTurnCompletion>> => {
        let idle: ReturnType<typeof setTimeout> | undefined;
        let toolsRunning = 0;
        // Once text streamed or a tool ran, asking again would repeat it.
        let began = false;
        // A stall limit on the model, as for a chat. While a tool runs the
        // model is waiting on this app, and Gezel's deadline for the call applies.
        const arm = () => {
          clearTimeout(idle);
          if (toolsRunning > 0 || controller.signal.aborted) return;
          idle = setTimeout(() => {
            ending ??= 'timeout';
            controller.abort();
          }, options.requestTimeoutMs ?? 180_000);
        };
        try {
          const request = parseAiTurnRequest(raw);
          if (!request)
            throw new MobileAiError('budget-exceeded', 'This AI request is invalid or too large.');
          // One conversation at a time, chats and turns alike: the phone has one engine.
          await reserveChat(controller, queued);
          await refresh();
          checkCancelled(controller.signal);
          const wanted =
            request.model ??
            preferences.model ??
            choices.find((model) => model.isDefault)?.id ??
            '';
          const model = descriptors.find(
            (entry) => entry.id === wanted || entry.aliases?.includes(wanted),
          );
          if (!model || model.availability !== 'available')
            throw new MobileAiError(
              'model-unavailable',
              model?.unavailable_reason ??
                'Choose an available on-device model in Settings → AI assistance.',
            );
          if (providerModelToolTurns(model).toolTurns?.supported !== true)
            throw new MobileAiError(
              'unsupported',
              'This model cannot look through your notes on this device. Choose another in Settings → AI assistance.',
            );
          modelId = model.id;
          const onEvent = (event: ProviderTurnEvent) => {
            if (controller.signal.aborted) return;
            if (event.kind === 'delta') {
              const text = event.text.replace(/\0/g, '');
              if (!text) return;
              began = true;
              emit({ kind: 'delta', text });
            } else {
              emit(event);
            }
            arm();
          };
          const onToolCall = async (
            call: AiTurnToolCallPayload,
            signal: AbortSignal,
          ): Promise<AiTurnToolResult> => {
            began = true;
            toolsRunning += 1;
            clearTimeout(idle);
            try {
              const result = parseAiTurnToolResult(
                await handlers.onToolCall({
                  ...call,
                  onCancel: (listener) => {
                    if (signal.aborted) listener();
                    else signal.addEventListener('abort', listener, { once: true });
                  },
                }),
              );
              if (!result)
                throw new Error('The tool gave a result that cannot be sent to the model.');
              return result;
            } finally {
              toolsRunning -= 1;
              arm();
            }
          };
          arm();
          let completion: AiTurnCompletion;
          for (let busy = 0; ; busy++) {
            try {
              completion = await runProviderTurn(
                { ...request, model: model.id },
                { onEvent, onToolCall },
                controller.signal,
              );
              break;
            } catch (error) {
              // Native refuses while a download starts or resumes; nothing
              // has happened yet, so wait and ask again.
              const delay = (options.busyRetryDelaysMs ?? busyRetryDelaysMs)[busy];
              if (began || controller.signal.aborted || delay === undefined || !nativeBusy(error))
                throw error;
              queued();
              await pause(delay, controller.signal);
              arm();
            }
          }
          if (ending === 'timeout') {
            const problem = aiError(tookTooLong());
            emit({ kind: 'error', error: problem, append: completion.append });
            return { ok: false, error: problem };
          }
          const value: AiTurnCompletion =
            ending === 'caller' ? { ...completion, finishReason: 'cancelled' } : completion;
          emit({ kind: 'done', completion: value });
          return { ok: true, value };
        } catch (error) {
          const append = providerTurnPartialTranscript(error);
          if (controller.signal.aborted && ending !== 'timeout') {
            const value: AiTurnCompletion = {
              text: '',
              model: modelId,
              finishReason: 'cancelled',
              usage: null,
              append: append ?? [],
              complete: false,
            };
            emit({ kind: 'done', completion: value });
            return { ok: true, value };
          }
          const problem = aiError(ending === 'timeout' ? tookTooLong() : error);
          emit({ kind: 'error', error: problem, ...(append ? { append } : {}) });
          return { ok: false, error: problem };
        } finally {
          clearTimeout(idle);
          release(controller);
        }
      })();
      return {
        done,
        cancel: () => {
          ending ??= 'caller';
          controller.abort();
        },
      };
    },
  };
  return {
    ai,
    suspend() {
      suspended = true;
      abortAll();
      update({ kind: 'unavailable', reason: preferences.enabled ? 'disconnected' : 'opt-out' });
      void embedding
        .suspend()
        .catch((error) => update({ kind: 'error', error: aiError(error), retryable: true }));
    },
    resume() {
      suspended = false;
      embedding.resume();
      if (preferences.enabled) void start();
    },
  };
}
