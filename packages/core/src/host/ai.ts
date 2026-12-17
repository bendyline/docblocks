/**
 * The host-agnostic AI seam.
 *
 * Nothing here names a provider product. Model ids are opaque strings, the
 * vocabulary is "provider" and "connection", and the capability is described by
 * what it can do rather than by what is installed behind it. That is deliberate:
 * the desktop bridge, the VS Code bridge and any future mobile bridge all
 * satisfy this contract, and `packages/react` must never learn which one it is
 * talking to.
 *
 * Every operation that can fail for an expected reason returns `AiResult`
 * rather than rejecting. A provider that is not running, a user who declines
 * approval and a model that is still downloading are ordinary states of this
 * feature, not exceptions, and a renderer must be able to render them without a
 * try/catch around every call.
 */

/** An expected-failure envelope. Rejections stay reserved for genuine bugs. */
export type AiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AiError };

export type AiErrorCode =
  /** No provider is installed, running, or reachable. */
  | 'provider-unavailable'
  | 'approval-denied'
  | 'approval-timeout'
  | 'approval-expired'
  /** The stored credential no longer carries the scopes this operation needs. */
  | 'approval-required'
  /** The provider is reachable but has its connected-app surface switched off. */
  | 'inference-disabled'
  /** The provider believes this app already holds a credential we no longer have. */
  | 'already-connected'
  | 'model-unavailable'
  | 'model-download-failed'
  /** A hosted runtime was expected but is missing or unusable on this build. */
  | 'runtime-missing'
  | 'workspace-not-registered'
  /** The host does not implement this operation at all. */
  | 'unsupported'
  /**
   * The host refused the request itself before any model saw it: a shape or
   * size its wire policy does not accept. Always a bug in the app that built
   * it, never something the person did or a fault of their model.
   */
  | 'invalid-request'
  | 'budget-exceeded'
  | 'rate-limited'
  | 'timeout'
  | 'cancelled'
  | 'unknown';

export interface AiError {
  readonly code: AiErrorCode;
  /** Shown to the user. Never truncate a provider's own explanation into this. */
  readonly message: string;
  /** Optional diagnostic detail for logs; not for display. */
  readonly detail?: string;
}

/**
 * Why AI is not on offer.
 *
 * `opt-out` is first-class rather than an absence, because "the user has not
 * switched this on" must never be reported as a broken provider. A host may
 * still check whether its companion provider is installed so the settings UI
 * can explain the connection only when it is relevant; it must not connect or
 * start a hosted provider while this state holds.
 */
export type AiUnavailableReason =
  | 'opt-out'
  | 'platform-unsupported'
  | 'not-installed'
  | 'not-running'
  | 'disconnected';

export type AiConnectionStep =
  | 'detecting'
  | 'awaiting-approval'
  | 'preparing-model'
  | 'preparing-workspace';

export interface AiProgress {
  /** Short machine-ish label, e.g. `weights`. Bounded; not free prose. */
  readonly phase: string;
  readonly message: string;
  /** 0-100, or null when the work reports no measurable total. */
  readonly percent: number | null;
}

export interface AiProviderInfo {
  readonly name: string;
  readonly version: string | null;
  /** Whether the provider runs as a separate install or inside this app. */
  readonly mode: 'installed' | 'hosted' | 'remote';
}

export interface AiModelInfo {
  readonly id: string;
  readonly label: string;
  /** True when inference happens on this device. */
  readonly local: boolean;
  /** Token budget, when the provider reports one. Drives prompt budgeting. */
  readonly contextWindow: number | null;
  readonly isDefault: boolean;
  /** Omitted by hosts whose listing contains only ready models. */
  readonly availability?: 'available' | 'unavailable' | 'download-required' | 'downloading';
  /** Native readiness explanation, suitable for the model picker. */
  readonly unavailableReason?: string;
  /** How well this model does DocBlocks' own work, when the provider has measured it. */
  readonly docbench?: AiModelDocbench;
  /**
   * True when the operating system supplies this model (Apple Foundation
   * Models) rather than weights DocBlocks downloads. Settings still steers a
   * person whose only ready model is a system one toward the recommended
   * download, which does document work better. Omitted by older hosts.
   */
  readonly system?: boolean;
  /**
   * Whether this model can run tool turns ({@link DocBlocksHostAiAPI.runTurn}).
   * Omitted by hosts that have no tool turns, and for models that cannot.
   */
  readonly toolTurns?: AiModelToolTurns;
  /**
   * The window the model runs with on this device, in tokens, which can be
   * far below {@link contextWindow} (what the model was trained with). Size a
   * tool turn's instructions and tools to this. Omitted when the host cannot
   * say before the model is loaded.
   */
  readonly launchContextWindow?: number;
}

/** Whether, and how, a model can run tool turns. */
export interface AiModelToolTurns {
  readonly supported: boolean;
  readonly maxTools: number;
  /**
   * `wire`: a returned transcript replays tool calls and results exactly.
   * `text`: the model keeps only what was said between turns.
   */
  readonly transcript: 'wire' | 'text';
  /** Whether a tool round trip was measured for this model on this device. */
  readonly reliability: 'verified' | 'failed' | 'unverified';
}

/**
 * A model's docbench result: a judged 0–100 score for DocBlocks' document
 * work (review, writing, diagrams, slides, study aids, narration), measured
 * per build and engine by the provider's published benchmark.
 */
export interface AiModelDocbench {
  /** 0–100. */
  readonly score: number;
  /** Rank band within its round; models in one band are not reliably different. */
  readonly band: number;
  /** The docbench version that measured it; scores compare only within one. */
  readonly version: string;
  /** Per-family scores, 0–100, keyed by family id (`review`, `writing`, …). */
  readonly families: Readonly<Record<string, number>>;
}

/**
 * How a downloadable model fits this device's memory, as the provider judged
 * it. A model too big to run here never crosses the wire: the host drops it.
 */
export interface AiModelFit {
  /** `fits-offload` runs a Mixture-of-Experts model partly from system RAM. */
  readonly tier: 'fits' | 'fits-offload' | 'tight';
  /** A short phrase, such as "may run slowly". */
  readonly label: string;
  /** One sentence explaining the verdict. */
  readonly detail: string;
}

/** A provider-catalog model that can be added to this device. */
export interface AiModelDownloadInfo {
  readonly id: string;
  readonly label: string;
  readonly contextWindow: number | null;
  /** Expected weight download size, when the provider reports one. */
  readonly downloadBytes: number | null;
  readonly state: 'download-required' | 'downloading';
  /** Null when the provider did not rate this device. */
  readonly fit: AiModelFit | null;
  /** How well the model suits this device, 0–100; null when unrated. */
  readonly score: number | null;
  /** The provider's one recommendation for this device. */
  readonly recommended: boolean;
  /**
   * Measured quality on DocBlocks' work. When the provider has measured any
   * candidate, `score` and `recommended` rank by it among models that fit.
   */
  readonly docbench?: AiModelDocbench;
}

export type AiStatus =
  | { readonly kind: 'unavailable'; readonly reason: AiUnavailableReason }
  | {
      readonly kind: 'connecting';
      readonly step: AiConnectionStep;
      /**
       * A short challenge the user types into the provider to approve this app.
       * It is a one-time proof of presence, not a credential, which is why it
       * may cross to the renderer for display.
       */
      readonly verificationCode: string | null;
      readonly progress: AiProgress | null;
    }
  | {
      readonly kind: 'ready';
      readonly provider: AiProviderInfo;
      readonly model: AiModelInfo | null;
      readonly activeRequests: number;
    }
  | { readonly kind: 'error'; readonly error: AiError; readonly retryable: boolean };

export type AiReviewMode = 'off' | 'explicit' | 'implicit';

export interface AiPreferences {
  readonly enabled: boolean;
  /** Preferred model id, or null to take the provider's default. */
  readonly model: string | null;
  readonly reviewMode: AiReviewMode;
}

export type AiPreferencesPatch = Partial<AiPreferences>;

export interface AiChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/**
 * What the request is for.
 *
 * This exists so the host can apply different budgets to a person waiting on a
 * draft and a background review pass. It is never sent to the model. Only
 * `write` may spend its output budget reasoning; `study` (summaries, quizzes
 * and flashcards, made in many small calls with explicit caps) never does.
 */
export type AiChatPurpose = 'write' | 'review' | 'illustrate' | 'study' | 'chat';

/**
 * Structured output: the reply should be one JSON value matching `schema`, a
 * JSON Schema object. Hosts that can enforce it do (llama.cpp with a grammar,
 * Apple's on-device model with guided generation); others ignore it. Callers
 * still validate the reply.
 */
export interface AiResponseFormat {
  readonly type: 'json_schema';
  /** A short identifier for the shape, such as `presentation_slide`. */
  readonly name: string;
  readonly schema: Readonly<Record<string, unknown>>;
}

export interface AiChatRequest {
  readonly messages: readonly AiChatMessage[];
  /** Opaque provider model id. Omitted means "the host's current choice". */
  readonly model?: string;
  readonly temperature?: number;
  /** Optional caller cap. Writing without one uses the host/model's available capacity. */
  readonly maxTokens?: number;
  readonly purpose: AiChatPurpose;
  readonly responseFormat?: AiResponseFormat;
  /**
   * What to search knowledge catalogs for. Without it a provider searches with
   * the last user message, which for a templated prompt is mostly document,
   * unless {@link searchKnowledge} is false.
   */
  readonly knowledgeQuery?: string;
  /**
   * False sends the request without reference passages: the host searches no
   * knowledge catalog for it. For a task whose prompt forbids adding
   * information, such as tidying a transcript, where any passage can only
   * mislead. Omitted means search. A request that searches nothing names no
   * {@link knowledgeQuery}, citations or {@link workspacePassages}.
   */
  readonly searchKnowledge?: boolean;
  /**
   * Number knowledge passages and ask the model to cite them as `[n]`. Only a
   * caller that checks and renders citations should: the markers otherwise
   * end up in its output.
   */
  readonly knowledgeCitations?: boolean;
  /**
   * Passages from the person's own workspace, found by meaning for this
   * request. The host offers them with its knowledge catalogs' passages,
   * under the same budget and citation numbering; a provider that judges
   * relevance (Gezel's relevance model) may leave some or all of them out.
   */
  readonly workspacePassages?: readonly AiWorkspacePassage[];
}

/** One workspace passage offered as evidence; see {@link AiChatRequest.workspacePassages}. */
export interface AiWorkspacePassage {
  /** `knowledge://local/<catalog>/<path>#line=a-b`, the citation grammar. */
  readonly uri: string;
  /** The note's title, with the headings above the passage. */
  readonly title: string;
  readonly text: string;
}

export interface AiChatCompletion {
  readonly text: string;
  readonly model: string;
  readonly finishReason: 'stop' | 'length' | 'cancelled';
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null;
}

/** Request-local metadata. Unknown counts stay null; streamed chunks are not tokens. */
export interface AiChatProgress {
  readonly phase: 'starting' | 'queued' | 'loading_model' | 'prefill' | 'reasoning' | 'generating';
  /** Engine-reported percentage for model loading or prompt processing only. */
  readonly percent: number | null;
  /** Exact engine count, including private reasoning when the engine counts it. */
  readonly outputTokens: number | null;
  readonly tokensPerSecond: number | null;
}

/** One reference passage the model was given; its citation number is its position from 1. */
export interface AiChatEvidence {
  readonly title: string;
  readonly catalogId: string;
  readonly text: string;
  /**
   * The passage's `knowledge://` citation, when the provider reported it. A
   * workspace passage's (`knowledge://local/…`) names its note and lines.
   */
  readonly uri?: string;
}

/** One knowledge catalog that contributed reference passages to a request. */
export interface AiChatKnowledgeSource {
  readonly catalogId: string;
  /** The catalog's display name, or its id when the provider did not name it. */
  readonly name: string;
  /** Distinct titles of the cited articles, best first. */
  readonly titles: readonly string[];
}

/**
 * What the person's enabled knowledge catalogs added to one request. A
 * provider sends this at most once, before any text, and only when at least
 * one catalog is enabled.
 */
export type AiChatKnowledge =
  | {
      readonly outcome: 'used';
      readonly sources: readonly AiChatKnowledgeSource[];
      /**
       * The passages the model was given, in citation order: it was asked to
       * cite `evidence[0]` as `[1]`. Its output can be checked against them.
       */
      readonly evidence: readonly AiChatEvidence[];
    }
  /** The catalogs were searched and nothing relevant came back. */
  | { readonly outcome: 'none' }
  /** The catalogs could not be consulted: retrieval failed or the prompt left no room. */
  | { readonly outcome: 'skipped' };

export type AiChatEvent =
  | { readonly kind: 'knowledge'; readonly knowledge: AiChatKnowledge }
  | { readonly kind: 'progress'; readonly progress: AiChatProgress }
  | { readonly kind: 'delta'; readonly text: string }
  | { readonly kind: 'done'; readonly completion: AiChatCompletion }
  | { readonly kind: 'error'; readonly error: AiError };

/** Check AI output for specific details that nothing the model was shown supports. */
export interface AiFactCheckRequest {
  /** The output, as Markdown. */
  readonly text: string;
  /** Reference passage texts the model was given, `[1]` first. */
  readonly evidence: readonly string[];
  /**
   * The model was asked to cite passages by number, and its numbers match
   * `evidence`: check each sentence against what it cites. Otherwise each
   * sentence is checked against all of the evidence and markers are ignored.
   */
  readonly citations: boolean;
  /** What the person supplied: their instructions and document. Details found here need no source. */
  readonly given: string;
}

export interface AiFactCheckSentence {
  /** The sentence without citation markers, possibly shortened. */
  readonly text: string;
  /** `bad-citation`: it cites a passage number the model was never given. */
  readonly problem: 'unsourced' | 'bad-citation';
  /** The names, dates, numbers or quotations no source shows. */
  readonly missing: readonly string[];
  /**
   * A missing detail is a year, number, month or quotation. Names alone are a
   * weaker signal: capitalized words are the noisiest part of the check.
   */
  readonly strong: boolean;
}

export interface AiFactCheck {
  /** Sentences that state something checkable. */
  readonly checked: number;
  /** Sentences stating details no source shows, strongest first. */
  readonly unsourced: readonly AiFactCheckSentence[];
}

export interface AiChatHandle {
  readonly done: Promise<AiResult<AiChatCompletion>>;
  cancel(): void;
}

/**
 * One explicitly requested model install.
 *
 * Cancelling stops this caller's progress stream. A provider-owned background
 * download may still finish and appear in the next model refresh.
 */
export interface AiModelInstallHandle {
  readonly done: Promise<AiResult<AiModelInfo>>;
  cancel(): void;
}

export type AiModelInstallEvent =
  | { readonly kind: 'progress'; readonly progress: AiProgress }
  | { readonly kind: 'done'; readonly model: AiModelInfo }
  | { readonly kind: 'error'; readonly error: AiError };

export interface AiEnsureWorkspaceHandle {
  readonly done: Promise<AiResult<{ readonly indexed: boolean }>>;
  cancel(): void;
}

export interface AiSearchQuery {
  readonly query: string;
  readonly mode: 'names' | 'full';
  readonly maxResults?: number;
}

export interface AiSearchHit {
  /** Canonical root-relative workspace path. Never an absolute filesystem path. */
  readonly path: string;
  readonly title: string | null;
  readonly snippet: string | null;
  readonly score: number;
}

export interface AiSearchResult {
  readonly hits: readonly AiSearchHit[];
  readonly truncated: boolean;
}

export interface AiTranscribeRequest {
  readonly audio: ArrayBuffer;
  readonly mimeType: string;
  readonly language?: string;
}

export interface AiTranscript {
  readonly text: string;
  readonly language: string | null;
}

export interface AiSynthesizeRequest {
  readonly text: string;
  readonly voice?: string;
}

export interface AiSpeechAudio {
  readonly mimeType: 'audio/wav';
  readonly data: ArrayBuffer;
}

/**
 * The AI namespace on `DocBlocksHostAPI`.
 *
 * The members below the core group are optional one by one rather than as a
 * block, because they fail independently: a paired-device mobile host could
 * plausibly transcribe from its own microphone while offering no image
 * generation and no workspace index. `deriveHostCapabilities` observes each,
 * so a host cannot claim an ability whose member is missing.
 *
 * A host that cannot do AI at all — an unsupported platform — omits this whole
 * namespace rather than exposing one that always fails.
 */
export interface DocBlocksHostAiAPI {
  /** Optional catalog browsing, downloads, and retrieval model setup. */
  readonly knowledge?: import('./ai-knowledge.js').AiKnowledgeAPI;
  /** Optional on-device image generation and its models. */
  readonly images?: import('./ai-images.js').AiImagesAPI;
  /** Whether the host's user-installed companion provider is present. */
  providerInstalled(): Promise<boolean>;
  status(): Promise<AiStatus>;
  onStatus(listener: (status: AiStatus) => void): () => void;
  getPreferences(): Promise<AiPreferences>;
  setPreferences(patch: AiPreferencesPatch): Promise<AiPreferences>;
  /**
   * Run detection and approval. Called only from an explicit user gesture —
   * never at startup, where a silent reconnect is the host's own business.
   */
  connect(): Promise<AiResult<AiStatus>>;
  disconnect(): Promise<AiResult<null>>;
  models(): Promise<AiResult<readonly AiModelInfo[]>>;
  /** Catalog models this host can download. Optional for older providers. */
  availableModels?(): Promise<AiResult<readonly AiModelDownloadInfo[]>>;
  /**
   * Whether this device is worth suggesting AI on (see `ai-device.ts`). Cheap,
   * and never starts a provider, so it may be asked while AI is off.
   */
  deviceFit?(): Promise<import('./ai-device.js').AiDeviceFit>;
  /**
   * Find sentences whose names, dates, numbers or quotations appear in none of
   * the evidence or the person's own text. Mechanical: no model call.
   */
  checkFacts?(request: AiFactCheckRequest): Promise<AiResult<AiFactCheck>>;
  /** Start a model download from an explicit user gesture. */
  installModel?(modelId: string, onProgress?: (progress: AiProgress) => void): AiModelInstallHandle;
  /**
   * Start a streamed completion.
   *
   * The correlation id is minted by the bridge, not by the caller, so a
   * renderer cannot address another renderer's stream.
   */
  chat(request: AiChatRequest, onEvent: (event: AiChatEvent) => void): AiChatHandle;

  /**
   * Run one chat turn to its end, with tools the renderer runs.
   *
   * The host runs every round of the model and calls `handlers.onToolCall`
   * each time the model asks for a tool. Absent on hosts without tool turns;
   * a model says whether it can through {@link AiModelInfo.toolTurns}. Like
   * {@link chat}, the correlation id is minted by the bridge.
   */
  runTurn?(
    request: import('./ai-turns.js').AiTurnRequest,
    handlers: import('./ai-turns.js').AiTurnHandlers,
  ): import('./ai-turns.js').AiTurnHandle;

  /**
   * @deprecated The renderer's workspace index finds passages itself and sends
   * them as {@link AiChatRequest.workspacePassages}; no host implements this.
   */
  ensureWorkspace?(
    workspaceId: string,
    onProgress?: (progress: AiProgress) => void,
  ): AiEnsureWorkspaceHandle;
  /** @deprecated See {@link DocBlocksHostAiAPI.ensureWorkspace}; no host implements this. */
  search?(workspaceId: string, query: AiSearchQuery): Promise<AiResult<AiSearchResult>>;
  /** @deprecated Speech lives on `DocBlocksHostAPI.speech`; no host implements this. */
  transcribe?(request: AiTranscribeRequest): Promise<AiResult<AiTranscript>>;
  /** @deprecated Speech lives on `DocBlocksHostAPI.speech`; no host implements this. */
  synthesize?(request: AiSynthesizeRequest): Promise<AiResult<AiSpeechAudio>>;
}
