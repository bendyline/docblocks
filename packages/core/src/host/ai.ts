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
 *
 * The shapes DocBlocks shares with other apps are Gezel's app kit port
 * (`@bendyline/gezel-app-kit`), re-exported here; change them in the kit.
 * What is DocBlocks' own is defined below: its request purposes, review mode,
 * fact check, and `DocBlocksHostAiAPI` with its image and deprecated members.
 */
import type {
  AiChatCompletion,
  AiChatEvent,
  AiChatEvidence,
  AiChatHandle,
  AiChatKnowledge,
  AiChatKnowledgeSource,
  AiChatMessage,
  AiChatProgress,
  AiConnectionStep,
  AiError,
  AiErrorCode,
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelInstallEvent,
  AiModelInstallHandle,
  AiModelToolTurns,
  AiProgress,
  AiProviderInfo,
  AiResponseFormat,
  AiResult,
  AiStatus,
  AiUnavailableReason,
  AiWorkspacePassage,
  AiChatRequest as KitAiChatRequest,
  AiPreferences as KitAiPreferences,
} from '@bendyline/gezel-app-kit';

export type {
  AiChatCompletion,
  AiChatEvent,
  AiChatEvidence,
  AiChatHandle,
  AiChatKnowledge,
  AiChatKnowledgeSource,
  AiChatMessage,
  AiChatProgress,
  AiConnectionStep,
  AiError,
  AiErrorCode,
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelInstallEvent,
  AiModelInstallHandle,
  AiModelToolTurns,
  AiProgress,
  AiProviderInfo,
  AiResponseFormat,
  AiResult,
  AiStatus,
  AiUnavailableReason,
  AiWorkspacePassage,
};

export type AiReviewMode = 'off' | 'explicit' | 'implicit';

/** The kit's preferences, plus when DocBlocks reviews a document. */
export interface AiPreferences extends KitAiPreferences {
  readonly reviewMode: AiReviewMode;
}

export type AiPreferencesPatch = Partial<AiPreferences>;

/**
 * What the request is for.
 *
 * This exists so the host can apply different budgets to a person waiting on a
 * draft and a background review pass. It is never sent to the model. Only
 * `write` may spend its output budget reasoning; `study` (summaries, quizzes
 * and flashcards, made in many small calls with explicit caps) never does.
 */
export type AiChatPurpose = 'write' | 'review' | 'illustrate' | 'study' | 'chat';

/** The kit's chat request, for one of DocBlocks' own purposes. */
export interface AiChatRequest extends KitAiChatRequest {
  readonly purpose: AiChatPurpose;
}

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
