/**
 * Host bridge — shared types + runtime access for the Electron desktop
 * host. The renderer calls `getDocBlocksHost()` to reach the preload
 * contextBridge; `isElectronHost()` gates desktop-only UI branches.
 */

export {
  HOST_PLATFORMS,
  HOST_SURFACE_KINDS,
  NO_HOST_CAPABILITIES,
  deriveHostCapabilities,
  parseHostEnvironment,
} from './capabilities.js';
export type { HostCapabilities, HostPlatform, HostSurfaceKind } from './capabilities.js';

export type {
  AiChatCompletion,
  AiChatEvent,
  AiChatEvidence,
  AiChatHandle,
  AiChatKnowledge,
  AiChatKnowledgeSource,
  AiChatMessage,
  AiChatProgress,
  AiChatPurpose,
  AiChatRequest,
  AiWorkspacePassage,
  AiConnectionStep,
  AiEnsureWorkspaceHandle,
  AiError,
  AiErrorCode,
  AiFactCheck,
  AiFactCheckRequest,
  AiFactCheckSentence,
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelInstallEvent,
  AiModelInstallHandle,
  AiPreferences,
  AiPreferencesPatch,
  AiProgress,
  AiProviderInfo,
  AiResponseFormat,
  AiResult,
  AiReviewMode,
  AiSearchHit,
  AiSearchQuery,
  AiSearchResult,
  AiSpeechAudio,
  AiStatus,
  AiSynthesizeRequest,
  AiTranscribeRequest,
  AiTranscript,
  AiUnavailableReason,
  DocBlocksHostAiAPI,
} from './ai.js';

export {
  AI_WIRE_LIMITS,
  parseAiChatEvent,
  parseAiChatKnowledge,
  parseAiChatProgress,
  parseAiChatRequest,
  parseAiWorkspacePassages,
  parseAiError,
  parseAiFactCheck,
  parseAiFactCheckRequest,
  parseAiModelDocbench,
  parseAiModelDownloadInfo,
  parseAiModelDownloadInfoList,
  parseAiModelInfo,
  parseAiModelInfoList,
  parseAiModelInstallEvent,
  parseAiPreferences,
  parseAiPreferencesPatch,
  parseAiProgress,
  parseAiStatus,
} from './ai-wire-policy.js';

export type {
  DocBlocksHostSpeechAPI,
  SpeechAudioChunk,
  SpeechWordTiming,
  SpeechCatalog,
  SpeechError,
  SpeechErrorCode,
  SpeechInstallEvent,
  SpeechInstallHandle,
  SpeechModelInfo,
  SpeechModelKind,
  SpeechPreferences,
  SpeechPreferencesPatch,
  SpeechProgress,
  SpeechReadiness,
  SpeechReadinessState,
  SpeechResult,
  SpeechSegment,
  SpeechStatus,
  SpeechSynthesisHandle,
  SpeechSynthesisSummary,
  SpeechSynthesizeEvent,
  SpeechSynthesizeRequest,
  SpeechTranscribeRequest,
  SpeechTranscript,
  SpeechVoiceInfo,
  SpeechWord,
} from './speech.js';

export {
  SPEECH_WIRE_LIMITS,
  isSpeechModelId,
  parseSpeechAudioChunk,
  parseSpeechCatalog,
  parseSpeechError,
  parseSpeechInstallEvent,
  parseSpeechModelInfo,
  parseSpeechModelKind,
  parseSpeechNullResult,
  parseSpeechPreferences,
  parseSpeechPreferencesPatch,
  parseSpeechProgress,
  parseSpeechReadiness,
  parseSpeechResult,
  parseSpeechStatus,
  parseSpeechSynthesisSummary,
  parseSpeechSynthesizeEvent,
  parseSpeechSynthesizeRequest,
  parseSpeechTranscribeRequest,
  parseSpeechTranscript,
  parseSpeechVoiceInfo,
} from './speech-wire-policy.js';

export {
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  WORKSPACE_KNOWLEDGE_NAME,
  parseWorkspacePassageUri,
  withWorkspaceCatalogId,
  workspacePassageUri,
  type WorkspacePassageReference,
} from './ai-workspace-knowledge.js';

export type {
  DocBlocksHostEmbeddingsAPI,
  EmbeddingKind,
  EmbeddingsRequest,
  EmbeddingsStatus,
  EmbeddingsTokenizer,
} from './embeddings.js';
export type {
  DocBlocksHostNotificationsAPI,
  HostReminder,
  NotificationPermission,
} from './notifications.js';
export {
  NOTIFICATION_LIMITS,
  parseBadgeCount,
  parseHostReminders,
  parseNotificationPermission,
} from './notifications.js';
export {
  EMBEDDINGS_WIRE_LIMITS,
  parseEmbeddingsRequest,
  parseEmbeddingsStatus,
  parseEmbeddingsTokenizer,
  parseEmbeddingsVectors,
} from './embeddings.js';

export type {
  DocBlocksHostAPI,
  DocBlocksHostExternalAPI,
  DocBlocksHostWorkspacesAPI,
  DocBlocksHostShellAPI,
  DocBlocksHostClipboardAPI,
  DocBlocksHostExportAPI,
  DocBlocksHostFfmpegAPI,
  DocBlocksHostUpdaterAPI,
  DocBlocksHostLifecycleAPI,
  DocBlocksHostMenuAPI,
  HostPinnedDocument,
  ElectronWorkspaceInfo,
  ExternalBinaryCommitResult,
  HostCloseReason,
  HostEnvironment,
  HostExportTargetGrant,
  HostPrepareCloseRequest,
  HostPrepareCloseResult,
  MenuCommand,
  OpenRequest,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdaterStatus,
} from './types.js';

export type {
  DocBlocksHostGitAPI,
  GitBranchInfo,
  GitCapabilities,
  GitCloneHandle,
  GitCloneProgress,
  GitError,
  GitErrorCode,
  GitFileAtRevision,
  GitFileChange,
  GitFileStatusCode,
  GitLogEntry,
  GitLogOptions,
  GitRemoteInfo,
  GitRepoDetection,
  GitResult,
  GitRevision,
  GitStatus,
} from './git.js';

export {
  ELECTRON_FILE_SYSTEM_V2_CAPABILITIES,
  FILE_SYSTEM_TRANSFER_LIMITS,
  FILE_SYSTEM_DIRECTORY_LIMITS,
  FILE_SYSTEM_ENUMERATION_LIMITS,
  type HostFileSystemEnumerationStep,
  type HostFileSystemReadTransfer,
  type DocBlocksHostFsV2API,
  type HostFileSystemV2OpenRequest,
  type HostFileSystemV2Result,
  type HostFileSystemV2WatchMessage,
} from './filesystem-v2.js';

export {
  EXPORT_TRANSFER_LIMITS,
  HOST_WIRE_LIMITS,
  MAX_HOST_PINNED_DOCUMENTS,
  SUPPORT_EMAIL_ADDRESS,
  isBoundedBytePayload,
  isBoundedString,
  isTrustedRendererUrl,
  parseExternalHttpUrl,
  parseOpenExternalUrl,
  parseOpenRequest,
  parsePinnedMenuDocuments,
  parseSupportMailtoUrl,
} from './wire-policy.js';

export { DOCBLOCKS_APP_IDENTITY, rendererEntryUrl, type AppIdentity } from './app-identity.js';
export * from './ai-knowledge.js';
export * from './ai-turns.js';
export * from './ai-images.js';
export {
  DIAGNOSTIC_LIMITS,
  describeDiagnosticDetail,
  noteSwallowed,
  parseDiagnosticEntry,
  recentDiagnostics,
  reportDiagnostic,
  setDiagnosticsSink,
  watchUncaughtErrors,
  type DiagnosticEntry,
  type DiagnosticLevel,
  type DocBlocksHostDiagnosticsAPI,
} from './diagnostics.js';
export {
  AI_SUGGESTION_MIN_BYTES,
  aiDeviceFit,
  parseAiDeviceFit,
  suggestsLocalAi,
  type AiDeviceFit,
  type AiDeviceMemory,
} from './ai-device.js';
export {
  buildChatCompletionBody,
  isLocalEngineModel,
  type ChatCompletionBody,
  type ChatCompletionBodyInput,
  type ChatCompletionBodyOptions,
  type ChatCompletionMessage,
} from './ai-transport.js';
export {
  providerModelDocbench,
  providerModelIsSystem,
  providerModelLaunchWindow,
  providerModelRanking,
  providerModelToolTurns,
  sortModelDownloads,
  type ProviderModelRanking,
  type ProviderModelRatings,
} from './ai-provider-models.js';
export {
  providerTurnEvent,
  providerTurnPartialTranscript,
  providerTurnRunner,
  type ProviderTurnEvent,
  type ProviderTurnHooks,
  type ProviderTurnInput,
  type ProviderTurnMessage,
  type ProviderTurnOptions,
  type ProviderTurnRequest,
  type ProviderTurnResult,
  type ProviderTurnRunner,
  type ProviderTurnTool,
  type ProviderTurnToolContext,
  type ProviderTurnWireEvent,
} from './ai-provider-turns.js';

import type { DocBlocksHostAPI, HostEnvironment } from './types.js';
import {
  NO_HOST_CAPABILITIES,
  deriveHostCapabilities,
  parseHostEnvironment,
  type HostCapabilities,
} from './capabilities.js';

function rawHost(): unknown {
  if (typeof globalThis === 'undefined') return null;
  return (globalThis as { docBlocksHost?: unknown }).docBlocksHost ?? null;
}

/** True when any privileged host bridge is installed. */
export function hasDocBlocksHost(): boolean {
  return deriveHostCapabilities(rawHost()) !== NO_HOST_CAPABILITIES;
}

/**
 * What the installed host can do. All-false when there is no host, so callers
 * never need a null check before asking.
 */
export function getHostCapabilities(): HostCapabilities {
  return deriveHostCapabilities(rawHost());
}

/** Ask one capability question. The replacement for `isElectronHost()`. */
export function hostSupports(capability: keyof HostCapabilities): boolean {
  return getHostCapabilities()[capability];
}

/** The parsed host environment, or null when there is no trustworthy host. */
export function getHostEnvironment(): HostEnvironment | null {
  const host = rawHost();
  if (typeof host !== 'object' || host === null) return null;
  return parseHostEnvironment((host as { env?: unknown }).env);
}

/**
 * @deprecated Ask a capability with `hostSupports(...)` instead. This conflated
 * a dozen unrelated decisions into one boolean that no non-Electron host can
 * answer honestly. Retained only until the last caller is migrated.
 */
export function isElectronHost(): boolean {
  return getHostEnvironment()?.surface === 'electron';
}

/** Return the host API, or throw if not running under Electron. */
export function getDocBlocksHost(): DocBlocksHostAPI {
  const host = (globalThis as { docBlocksHost?: DocBlocksHostAPI }).docBlocksHost;
  if (!host) {
    throw new Error('docBlocksHost is not available — not running under Electron?');
  }
  return host;
}

/** Return the host API, or null if not running under Electron. */
export function maybeGetDocBlocksHost(): DocBlocksHostAPI | null {
  return (globalThis as { docBlocksHost?: DocBlocksHostAPI }).docBlocksHost ?? null;
}
