import { HOST_WIRE_LIMITS, isBoundedString } from './wire-policy.js';
import { parseWorkspacePassageUri } from './ai-workspace-knowledge.js';
import type {
  AiChatEvent,
  AiChatEvidence,
  AiChatKnowledge,
  AiChatKnowledgeSource,
  AiFactCheck,
  AiFactCheckRequest,
  AiFactCheckSentence,
  AiChatMessage,
  AiChatProgress,
  AiChatPurpose,
  AiChatRequest,
  AiWorkspacePassage,
  AiConnectionStep,
  AiError,
  AiErrorCode,
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelInstallEvent,
  AiModelToolTurns,
  AiPreferences,
  AiPreferencesPatch,
  AiProgress,
  AiResponseFormat,
  AiReviewMode,
  AiStatus,
  AiUnavailableReason,
} from './ai.js';

/**
 * Bounds for the AI boundary.
 *
 * These are deliberately separate from `HOST_WIRE_LIMITS`: a prompt is not a
 * document, and a delta is not a label. Sizing them together would mean either
 * a 20 MiB prompt or a 2 KiB completion.
 */
export const AI_WIRE_LIMITS = Object.freeze({
  messageEntries: 64,
  /** Sum of every message's content in one request. */
  promptCharacters: 256 * 1024,
  deltaCharacters: 16 * 1024,
  /** Generated documents have the same transport capacity as other documents. */
  completionCharacters: HOST_WIRE_LIMITS.documentCharacters,
  maxTokensCeiling: 32_768,
  temperatureCeiling: 2,
  /** A response schema describes a reply's shape; it is not another prompt. */
  responseSchemaCharacters: 16 * 1024,
  verificationCodeCharacters: 16,
  progressPhaseCharacters: 64,
  /** Catalogs, and titles per catalog, one request can cite; Gezel sends at most 8 passages. */
  knowledgeSources: 8,
  knowledgeTitles: 8,
  knowledgeTitleCharacters: 256,
  /** A knowledge search; Gezel accepts up to 8,192 characters. */
  knowledgeQueryCharacters: 8192,
  /** Passage texts sent with a knowledge report; Gezel caps a retrieval at 24,000 characters. */
  knowledgeEvidence: 8,
  knowledgeEvidenceCharacters: 24 * 1024,
  /** Workspace passages one request may carry, and their text; a passage is ~420 tokens. */
  workspacePassages: 6,
  workspacePassageCharacters: 4_000,
  workspacePassagesCharacters: 12_000,
  workspacePassageUriCharacters: 2_048,
  /**
   * A fact check reads one draft against every passage its run was given. It
   * runs synchronously in the host; at these bounds it takes tens of ms.
   */
  factCheckTextCharacters: 64 * 1024,
  factCheckEvidence: 64,
  factCheckEvidenceCharacters: 128 * 1024,
  factCheckGivenCharacters: 128 * 1024,
  factCheckSentences: 50,
  factCheckSentenceCharacters: 1_000,
  factCheckDetails: 16,
  modelEntries: 200,
  /** docbench families per model; the v1 pack has six. */
  docbenchFamilies: 16,
  contextWindowCeiling: 8_000_000,
  downloadBytesCeiling: Number.MAX_SAFE_INTEGER,
});

const CHAT_ROLES: ReadonlySet<string> = new Set(['system', 'user', 'assistant']);
const CHAT_PURPOSES: ReadonlySet<string> = new Set([
  'write',
  'review',
  'illustrate',
  'study',
  'chat',
]);
const REVIEW_MODES: ReadonlySet<string> = new Set(['off', 'explicit', 'implicit']);
const FINISH_REASONS: ReadonlySet<string> = new Set(['stop', 'length', 'cancelled']);
const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  'opt-out',
  'platform-unsupported',
  'not-installed',
  'not-running',
  'disconnected',
]);
const CONNECTION_STEPS: ReadonlySet<string> = new Set([
  'detecting',
  'awaiting-approval',
  'preparing-model',
  'preparing-workspace',
]);
const PROVIDER_MODES: ReadonlySet<string> = new Set(['installed', 'hosted', 'remote']);
const ERROR_CODES: ReadonlySet<string> = new Set([
  'provider-unavailable',
  'approval-denied',
  'approval-timeout',
  'approval-expired',
  'approval-required',
  'inference-disabled',
  'already-connected',
  'model-unavailable',
  'model-download-failed',
  'runtime-missing',
  'workspace-not-registered',
  'unsupported',
  'invalid-request',
  'budget-exceeded',
  'rate-limited',
  'timeout',
  'cancelled',
  'unknown',
]);
const MODEL_DOWNLOAD_STATES: ReadonlySet<string> = new Set(['download-required', 'downloading']);
const MODEL_FIT_TIERS: ReadonlySet<string> = new Set(['fits', 'fits-offload', 'tight']);

type AiChatCompletionUsage = {
  readonly promptTokens: number;
  readonly completionTokens: number;
} | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

/** Allow a fixed key set, with a declared subset permitted to be absent. */
function hasKeysWithin(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return false;
  }
  return required.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function isFiniteInRange(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum
  );
}

function isNonNegativeInteger(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum;
}

export function parseAiError(value: unknown): AiError | null {
  if (!isRecord(value)) return null;
  if (!hasKeysWithin(value, ['code', 'message'], ['detail'])) return null;
  if (typeof value.code !== 'string' || !ERROR_CODES.has(value.code)) return null;
  if (!isBoundedString(value.message, HOST_WIRE_LIMITS.messageCharacters)) return null;
  if (
    value.detail !== undefined &&
    !isBoundedString(value.detail, HOST_WIRE_LIMITS.messageCharacters)
  ) {
    return null;
  }
  const error: AiError = {
    code: value.code as AiErrorCode,
    message: value.message,
    ...(value.detail === undefined ? {} : { detail: value.detail as string }),
  };
  return error;
}

export function parseAiProgress(value: unknown): AiProgress | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['phase', 'message', 'percent'])) return null;
  if (!isBoundedString(value.phase, AI_WIRE_LIMITS.progressPhaseCharacters, 1)) return null;
  if (!isBoundedString(value.message, HOST_WIRE_LIMITS.messageCharacters)) return null;
  if (value.percent !== null && !isFiniteInRange(value.percent, 0, 100)) return null;
  return { phase: value.phase, message: value.message, percent: value.percent as number | null };
}

/** A measured docbench result: bounded scores, a positive band, and a version. */
export function parseAiModelDocbench(value: unknown): AiModelDocbench | null {
  if (!isRecord(value) || !hasExactKeys(value, ['score', 'band', 'version', 'families'])) {
    return null;
  }
  if (!isFiniteInRange(value.score, 0, 100)) return null;
  if (!isNonNegativeInteger(value.band, AI_WIRE_LIMITS.modelEntries) || value.band === 0) {
    return null;
  }
  if (!isBoundedString(value.version, AI_WIRE_LIMITS.progressPhaseCharacters, 1)) return null;
  if (!isRecord(value.families)) return null;
  const entries = Object.entries(value.families);
  if (entries.length > AI_WIRE_LIMITS.docbenchFamilies) return null;
  const families: Record<string, number> = {};
  for (const [id, score] of entries) {
    if (!isBoundedString(id, AI_WIRE_LIMITS.progressPhaseCharacters, 1)) return null;
    if (!isFiniteInRange(score, 0, 100)) return null;
    families[id] = score;
  }
  return { score: value.score, band: value.band, version: value.version, families };
}

/** `{ docbench }` when the value carries a valid one; null when it carries an invalid one. */
function docbenchField(value: Record<string, unknown>): { docbench?: AiModelDocbench } | null {
  if (value.docbench === undefined) return {};
  const docbench = parseAiModelDocbench(value.docbench);
  return docbench ? { docbench } : null;
}

export function parseAiModelInfo(value: unknown): AiModelInfo | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['id', 'label', 'local', 'contextWindow', 'isDefault'],
      [
        'availability',
        'unavailableReason',
        'docbench',
        'system',
        'toolTurns',
        'launchContextWindow',
      ],
    )
  )
    return null;
  const docbench = docbenchField(value);
  if (!docbench) return null;
  const toolTurns = value.toolTurns === undefined ? undefined : parseToolTurns(value.toolTurns);
  if (toolTurns === null) return null;
  if (
    value.launchContextWindow !== undefined &&
    (!isNonNegativeInteger(value.launchContextWindow, AI_WIRE_LIMITS.contextWindowCeiling) ||
      value.launchContextWindow === 0)
  )
    return null;
  if (!isBoundedString(value.id, HOST_WIRE_LIMITS.identifierCharacters, 1)) return null;
  if (!isBoundedString(value.label, HOST_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (typeof value.local !== 'boolean') return null;
  if (typeof value.isDefault !== 'boolean') return null;
  if (value.system !== undefined && typeof value.system !== 'boolean') return null;
  if (
    value.availability !== undefined &&
    !['available', 'unavailable', 'download-required', 'downloading'].includes(
      value.availability as string,
    )
  )
    return null;
  if (
    value.unavailableReason !== undefined &&
    (!isBoundedString(value.unavailableReason, HOST_WIRE_LIMITS.messageCharacters, 1) ||
      value.availability === undefined ||
      value.availability === 'available')
  )
    return null;
  if (value.isDefault && value.availability !== undefined && value.availability !== 'available')
    return null;
  if (
    value.contextWindow !== null &&
    !isNonNegativeInteger(value.contextWindow, AI_WIRE_LIMITS.contextWindowCeiling)
  ) {
    return null;
  }
  return {
    id: value.id,
    label: value.label,
    local: value.local,
    contextWindow: value.contextWindow as number | null,
    isDefault: value.isDefault,
    ...(value.availability === undefined
      ? {}
      : {
          availability: value.availability as AiModelInfo['availability'],
        }),
    ...(value.unavailableReason === undefined
      ? {}
      : {
          unavailableReason: value.unavailableReason as string,
        }),
    ...docbench,
    ...(value.system === undefined ? {} : { system: value.system }),
    ...(toolTurns === undefined ? {} : { toolTurns }),
    ...(value.launchContextWindow === undefined
      ? {}
      : { launchContextWindow: value.launchContextWindow as number }),
  };
}

function parseToolTurns(value: unknown): AiModelToolTurns | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['supported', 'maxTools', 'transcript', 'reliability'])) return null;
  if (typeof value.supported !== 'boolean' || !isNonNegativeInteger(value.maxTools, 1_024))
    return null;
  if (value.transcript !== 'wire' && value.transcript !== 'text') return null;
  if (
    value.reliability !== 'verified' &&
    value.reliability !== 'failed' &&
    value.reliability !== 'unverified'
  )
    return null;
  return {
    supported: value.supported,
    maxTools: value.maxTools,
    transcript: value.transcript,
    reliability: value.reliability,
  };
}

export function parseAiModelInfoList(value: unknown): AiModelInfo[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.modelEntries) return null;
  const models: AiModelInfo[] = [];
  for (const entry of value) {
    const model = parseAiModelInfo(entry);
    if (!model) return null;
    models.push(model);
  }
  return models;
}

function parseAiModelFit(value: unknown): AiModelFit | null {
  if (!isRecord(value) || !hasExactKeys(value, ['tier', 'label', 'detail'])) return null;
  if (typeof value.tier !== 'string' || !MODEL_FIT_TIERS.has(value.tier)) return null;
  if (!isBoundedString(value.label, HOST_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (!isBoundedString(value.detail, HOST_WIRE_LIMITS.messageCharacters)) return null;
  return { tier: value.tier as AiModelFit['tier'], label: value.label, detail: value.detail };
}

export function parseAiModelDownloadInfo(value: unknown): AiModelDownloadInfo | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['id', 'label', 'contextWindow', 'downloadBytes', 'state', 'fit', 'score', 'recommended'],
      ['docbench'],
    )
  ) {
    return null;
  }
  const docbench = docbenchField(value);
  if (!docbench) return null;
  const fit = value.fit === null ? null : parseAiModelFit(value.fit);
  if (value.fit !== null && !fit) return null;
  if (value.score !== null && !isNonNegativeInteger(value.score, 100)) return null;
  if (typeof value.recommended !== 'boolean') return null;
  if (!isBoundedString(value.id, HOST_WIRE_LIMITS.identifierCharacters, 1)) return null;
  if (!isBoundedString(value.label, HOST_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (
    value.contextWindow !== null &&
    !isNonNegativeInteger(value.contextWindow, AI_WIRE_LIMITS.contextWindowCeiling)
  ) {
    return null;
  }
  if (
    value.downloadBytes !== null &&
    (!isNonNegativeInteger(value.downloadBytes, AI_WIRE_LIMITS.downloadBytesCeiling) ||
      value.downloadBytes === 0)
  ) {
    return null;
  }
  if (typeof value.state !== 'string' || !MODEL_DOWNLOAD_STATES.has(value.state)) return null;
  return {
    id: value.id,
    label: value.label,
    contextWindow: value.contextWindow as number | null,
    downloadBytes: value.downloadBytes as number | null,
    state: value.state as AiModelDownloadInfo['state'],
    fit,
    score: value.score as number | null,
    recommended: value.recommended,
    ...docbench,
  };
}

export function parseAiModelDownloadInfoList(value: unknown): AiModelDownloadInfo[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.modelEntries) return null;
  const models: AiModelDownloadInfo[] = [];
  for (const entry of value) {
    const model = parseAiModelDownloadInfo(entry);
    if (!model) return null;
    models.push(model);
  }
  return models;
}

export function parseAiModelInstallEvent(value: unknown): AiModelInstallEvent | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'progress') {
    if (!hasExactKeys(value, ['kind', 'progress'])) return null;
    const progress = parseAiProgress(value.progress);
    return progress ? { kind: 'progress', progress } : null;
  }
  if (value.kind === 'done') {
    if (!hasExactKeys(value, ['kind', 'model'])) return null;
    const model = parseAiModelInfo(value.model);
    return model ? { kind: 'done', model } : null;
  }
  if (value.kind === 'error') {
    if (!hasExactKeys(value, ['kind', 'error'])) return null;
    const error = parseAiError(value.error);
    return error ? { kind: 'error', error } : null;
  }
  return null;
}

function parseAiChatMessage(value: unknown): AiChatMessage | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['role', 'content'])) return null;
  if (typeof value.role !== 'string' || !CHAT_ROLES.has(value.role)) return null;
  if (!isBoundedString(value.content, AI_WIRE_LIMITS.promptCharacters)) return null;
  return { role: value.role as AiChatMessage['role'], content: value.content };
}

const RESPONSE_FORMAT_NAME = /^[A-Za-z0-9_-]{1,64}$/u;

/** A JSON Schema object, bounded by its serialized size and copied as plain JSON. */
function parseAiResponseFormat(value: unknown): AiResponseFormat | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['type', 'name', 'schema'])) return null;
  if (value.type !== 'json_schema') return null;
  if (typeof value.name !== 'string' || !RESPONSE_FORMAT_NAME.test(value.name)) return null;
  if (!isRecord(value.schema)) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(value.schema);
  } catch {
    return null;
  }
  if (serialized.length > AI_WIRE_LIMITS.responseSchemaCharacters) return null;
  return {
    type: 'json_schema',
    name: value.name,
    schema: JSON.parse(serialized) as Record<string, unknown>,
  };
}

/**
 * Parse a renderer-originated chat request.
 *
 * The per-message bound is not enough on its own: sixty-four messages each just
 * under the cap would be sixteen megabytes of prompt. The total is what is
 * actually checked here.
 */
export function parseAiChatRequest(value: unknown): AiChatRequest | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['messages', 'purpose'],
      [
        'model',
        'temperature',
        'maxTokens',
        'responseFormat',
        'knowledgeQuery',
        'knowledgeCitations',
        'searchKnowledge',
        'workspacePassages',
      ],
    )
  ) {
    return null;
  }
  if (typeof value.purpose !== 'string' || !CHAT_PURPOSES.has(value.purpose)) return null;
  if (!Array.isArray(value.messages)) return null;
  if (value.messages.length < 1 || value.messages.length > AI_WIRE_LIMITS.messageEntries)
    return null;

  const messages: AiChatMessage[] = [];
  let totalCharacters = 0;
  for (const entry of value.messages) {
    const message = parseAiChatMessage(entry);
    if (!message) return null;
    totalCharacters += message.content.length;
    if (totalCharacters > AI_WIRE_LIMITS.promptCharacters) return null;
    messages.push(message);
  }

  if (
    value.model !== undefined &&
    !isBoundedString(value.model, HOST_WIRE_LIMITS.identifierCharacters, 1)
  ) {
    return null;
  }
  if (
    value.temperature !== undefined &&
    !isFiniteInRange(value.temperature, 0, AI_WIRE_LIMITS.temperatureCeiling)
  ) {
    return null;
  }
  if (
    value.maxTokens !== undefined &&
    !isNonNegativeInteger(value.maxTokens, AI_WIRE_LIMITS.maxTokensCeiling)
  ) {
    return null;
  }
  const responseFormat =
    value.responseFormat === undefined ? undefined : parseAiResponseFormat(value.responseFormat);
  if (responseFormat === null) return null;
  if (
    value.knowledgeQuery !== undefined &&
    !isBoundedString(value.knowledgeQuery, AI_WIRE_LIMITS.knowledgeQueryCharacters, 1)
  ) {
    return null;
  }
  if (value.knowledgeCitations !== undefined && typeof value.knowledgeCitations !== 'boolean') {
    return null;
  }
  const workspacePassages =
    value.workspacePassages === undefined
      ? undefined
      : parseAiWorkspacePassages(value.workspacePassages);
  if (workspacePassages === null) return null;
  if (value.searchKnowledge !== undefined && typeof value.searchKnowledge !== 'boolean') {
    return null;
  }
  // A request that searches nothing has nothing to search for, cite or merge.
  if (
    value.searchKnowledge === false &&
    (value.knowledgeQuery !== undefined ||
      value.knowledgeCitations === true ||
      workspacePassages !== undefined)
  ) {
    return null;
  }

  return {
    messages,
    purpose: value.purpose as AiChatPurpose,
    ...(value.model === undefined ? {} : { model: value.model as string }),
    ...(value.temperature === undefined ? {} : { temperature: value.temperature as number }),
    ...(value.maxTokens === undefined ? {} : { maxTokens: value.maxTokens as number }),
    ...(responseFormat === undefined ? {} : { responseFormat }),
    ...(value.knowledgeQuery === undefined
      ? {}
      : { knowledgeQuery: value.knowledgeQuery as string }),
    ...(value.knowledgeCitations === undefined
      ? {}
      : { knowledgeCitations: value.knowledgeCitations as boolean }),
    ...(value.searchKnowledge === undefined
      ? {}
      : { searchKnowledge: value.searchKnowledge as boolean }),
    ...(workspacePassages === undefined ? {} : { workspacePassages }),
  };
}

/** Workspace passages on a chat request: bounded, `knowledge://local/` citations only. */
export function parseAiWorkspacePassages(value: unknown): AiWorkspacePassage[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.workspacePassages) return null;
  const passages: AiWorkspacePassage[] = [];
  let total = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasKeysWithin(entry, ['uri', 'title', 'text'], [])) return null;
    const { uri, title, text } = entry;
    if (
      !isBoundedString(uri, AI_WIRE_LIMITS.workspacePassageUriCharacters, 1) ||
      !parseWorkspacePassageUri(uri)
    ) {
      return null;
    }
    if (!isBoundedString(title, AI_WIRE_LIMITS.knowledgeTitleCharacters, 1)) return null;
    if (!isBoundedString(text, AI_WIRE_LIMITS.workspacePassageCharacters, 1)) return null;
    total += text.length;
    if (total > AI_WIRE_LIMITS.workspacePassagesCharacters) return null;
    passages.push({ uri, title, text });
  }
  return passages;
}

export function parseAiChatProgress(value: unknown): AiChatProgress | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['phase', 'percent', 'outputTokens', 'tokensPerSecond'])) return null;
  if (
    value.phase !== 'starting' &&
    value.phase !== 'queued' &&
    value.phase !== 'loading_model' &&
    value.phase !== 'prefill' &&
    value.phase !== 'reasoning' &&
    value.phase !== 'generating'
  )
    return null;
  if (
    value.percent !== null &&
    ((value.phase !== 'loading_model' && value.phase !== 'prefill') ||
      !isFiniteInRange(value.percent, 0, 100))
  )
    return null;
  if (
    value.outputTokens !== null &&
    !isNonNegativeInteger(value.outputTokens, Number.MAX_SAFE_INTEGER)
  )
    return null;
  if (value.tokensPerSecond !== null && !isFiniteInRange(value.tokensPerSecond, 0, 10_000_000))
    return null;
  return {
    phase: value.phase,
    percent: value.percent as number | null,
    outputTokens: value.outputTokens as number | null,
    tokensPerSecond: value.tokensPerSecond as number | null,
  };
}

function parseAiChatKnowledgeSource(value: unknown): AiChatKnowledgeSource | null {
  if (!isRecord(value) || !hasExactKeys(value, ['catalogId', 'name', 'titles'])) return null;
  if (!isBoundedString(value.catalogId, HOST_WIRE_LIMITS.identifierCharacters, 1)) return null;
  if (!isBoundedString(value.name, HOST_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (!Array.isArray(value.titles) || value.titles.length > AI_WIRE_LIMITS.knowledgeTitles) {
    return null;
  }
  const titles: string[] = [];
  for (const title of value.titles) {
    if (!isBoundedString(title, AI_WIRE_LIMITS.knowledgeTitleCharacters, 1)) return null;
    titles.push(title);
  }
  return { catalogId: value.catalogId, name: value.name, titles };
}

export function parseAiChatKnowledge(value: unknown): AiChatKnowledge | null {
  if (!isRecord(value)) return null;
  if (value.outcome === 'none' || value.outcome === 'skipped') {
    return hasExactKeys(value, ['outcome']) ? { outcome: value.outcome } : null;
  }
  if (value.outcome !== 'used' || !hasExactKeys(value, ['outcome', 'sources', 'evidence'])) {
    return null;
  }
  const evidence = parseAiChatEvidence(value.evidence);
  if (!evidence) return null;
  if (
    !Array.isArray(value.sources) ||
    value.sources.length === 0 ||
    value.sources.length > AI_WIRE_LIMITS.knowledgeSources
  ) {
    return null;
  }
  const sources: AiChatKnowledgeSource[] = [];
  const ids = new Set<string>();
  for (const entry of value.sources) {
    const source = parseAiChatKnowledgeSource(entry);
    if (!source || ids.has(source.catalogId)) return null;
    ids.add(source.catalogId);
    sources.push(source);
  }
  return { outcome: 'used', sources, evidence };
}

function parseAiChatEvidence(value: unknown): AiChatEvidence[] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > AI_WIRE_LIMITS.knowledgeEvidence
  ) {
    return null;
  }
  const evidence: AiChatEvidence[] = [];
  let total = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasKeysWithin(entry, ['title', 'catalogId', 'text'], ['uri'])) {
      return null;
    }
    if (!isBoundedString(entry.title, AI_WIRE_LIMITS.knowledgeTitleCharacters)) return null;
    if (!isBoundedString(entry.catalogId, HOST_WIRE_LIMITS.identifierCharacters, 1)) return null;
    if (!isBoundedString(entry.text, AI_WIRE_LIMITS.knowledgeEvidenceCharacters, 1)) return null;
    const { uri } = entry;
    if (
      uri !== undefined &&
      (!isBoundedString(uri, AI_WIRE_LIMITS.workspacePassageUriCharacters, 1) ||
        !uri.startsWith('knowledge://'))
    ) {
      return null;
    }
    total += entry.text.length;
    if (total > AI_WIRE_LIMITS.knowledgeEvidenceCharacters) return null;
    evidence.push({
      title: entry.title,
      catalogId: entry.catalogId,
      text: entry.text,
      ...(uri === undefined ? {} : { uri }),
    });
  }
  return evidence;
}

/** Non-empty strings, at most `entries` of them and `characters` in all. */
function parseTextList(value: unknown, entries: number, characters: number): string[] | null {
  if (!Array.isArray(value) || value.length > entries) return null;
  let total = 0;
  const texts: string[] = [];
  for (const text of value) {
    if (!isBoundedString(text, characters, 1)) return null;
    total += text.length;
    if (total > characters) return null;
    texts.push(text);
  }
  return texts;
}

export function parseAiFactCheckRequest(value: unknown): AiFactCheckRequest | null {
  if (!isRecord(value) || !hasExactKeys(value, ['text', 'evidence', 'given', 'citations'])) {
    return null;
  }
  if (typeof value.citations !== 'boolean') return null;
  if (!isBoundedString(value.text, AI_WIRE_LIMITS.factCheckTextCharacters)) return null;
  if (!isBoundedString(value.given, AI_WIRE_LIMITS.factCheckGivenCharacters)) return null;
  const evidence = parseTextList(
    value.evidence,
    AI_WIRE_LIMITS.factCheckEvidence,
    AI_WIRE_LIMITS.factCheckEvidenceCharacters,
  );
  return evidence
    ? { text: value.text, evidence, given: value.given, citations: value.citations }
    : null;
}

function parseAiFactCheckSentence(value: unknown): AiFactCheckSentence | null {
  if (!isRecord(value) || !hasExactKeys(value, ['text', 'problem', 'missing', 'strong'])) {
    return null;
  }
  if (!isBoundedString(value.text, AI_WIRE_LIMITS.factCheckSentenceCharacters, 1)) return null;
  if (value.problem !== 'unsourced' && value.problem !== 'bad-citation') return null;
  if (typeof value.strong !== 'boolean') return null;
  if (!Array.isArray(value.missing) || value.missing.length > AI_WIRE_LIMITS.factCheckDetails) {
    return null;
  }
  const missing: string[] = [];
  for (const detail of value.missing) {
    if (!isBoundedString(detail, AI_WIRE_LIMITS.knowledgeTitleCharacters, 1)) return null;
    missing.push(detail);
  }
  return { text: value.text, problem: value.problem, missing, strong: value.strong };
}

export function parseAiFactCheck(value: unknown): AiFactCheck | null {
  if (!isRecord(value) || !hasExactKeys(value, ['checked', 'unsourced'])) return null;
  if (!isNonNegativeInteger(value.checked, Number.MAX_SAFE_INTEGER)) return null;
  if (
    !Array.isArray(value.unsourced) ||
    value.unsourced.length > AI_WIRE_LIMITS.factCheckSentences
  ) {
    return null;
  }
  const unsourced: AiFactCheckSentence[] = [];
  for (const entry of value.unsourced) {
    const sentence = parseAiFactCheckSentence(entry);
    if (!sentence) return null;
    unsourced.push(sentence);
  }
  return { checked: value.checked, unsourced };
}

export function parseAiChatEvent(value: unknown): AiChatEvent | null {
  if (!isRecord(value)) return null;

  if (value.kind === 'knowledge') {
    if (!hasExactKeys(value, ['kind', 'knowledge'])) return null;
    const knowledge = parseAiChatKnowledge(value.knowledge);
    return knowledge ? { kind: 'knowledge', knowledge } : null;
  }

  if (value.kind === 'progress') {
    if (!hasExactKeys(value, ['kind', 'progress'])) return null;
    const progress = parseAiChatProgress(value.progress);
    return progress ? { kind: 'progress', progress } : null;
  }

  if (value.kind === 'delta') {
    if (!hasExactKeys(value, ['kind', 'text'])) return null;
    if (!isBoundedString(value.text, AI_WIRE_LIMITS.deltaCharacters)) return null;
    return { kind: 'delta', text: value.text };
  }

  if (value.kind === 'done') {
    if (!hasExactKeys(value, ['kind', 'completion'])) return null;
    const completion = value.completion;
    if (!isRecord(completion)) return null;
    if (!hasExactKeys(completion, ['text', 'model', 'finishReason', 'usage'])) return null;
    if (!isBoundedString(completion.text, AI_WIRE_LIMITS.completionCharacters)) return null;
    if (!isBoundedString(completion.model, HOST_WIRE_LIMITS.identifierCharacters, 1)) return null;
    if (
      typeof completion.finishReason !== 'string' ||
      !FINISH_REASONS.has(completion.finishReason)
    ) {
      return null;
    }
    let usage: AiChatCompletionUsage = null;
    if (completion.usage !== null) {
      if (!isRecord(completion.usage)) return null;
      if (!hasExactKeys(completion.usage, ['promptTokens', 'completionTokens'])) return null;
      if (!isNonNegativeInteger(completion.usage.promptTokens, Number.MAX_SAFE_INTEGER))
        return null;
      if (!isNonNegativeInteger(completion.usage.completionTokens, Number.MAX_SAFE_INTEGER)) {
        return null;
      }
      usage = {
        promptTokens: completion.usage.promptTokens,
        completionTokens: completion.usage.completionTokens,
      };
    }
    return {
      kind: 'done',
      completion: {
        text: completion.text,
        model: completion.model,
        finishReason: completion.finishReason as 'stop' | 'length' | 'cancelled',
        usage,
      },
    };
  }

  if (value.kind === 'error') {
    if (!hasExactKeys(value, ['kind', 'error'])) return null;
    const error = parseAiError(value.error);
    return error ? { kind: 'error', error } : null;
  }

  return null;
}

export function parseAiStatus(value: unknown): AiStatus | null {
  if (!isRecord(value)) return null;

  if (value.kind === 'unavailable') {
    if (!hasExactKeys(value, ['kind', 'reason'])) return null;
    if (typeof value.reason !== 'string' || !UNAVAILABLE_REASONS.has(value.reason)) return null;
    return { kind: 'unavailable', reason: value.reason as AiUnavailableReason };
  }

  if (value.kind === 'connecting') {
    if (!hasExactKeys(value, ['kind', 'step', 'verificationCode', 'progress'])) return null;
    if (typeof value.step !== 'string' || !CONNECTION_STEPS.has(value.step)) return null;
    if (
      value.verificationCode !== null &&
      !isBoundedString(value.verificationCode, AI_WIRE_LIMITS.verificationCodeCharacters, 1)
    ) {
      return null;
    }
    let progress: AiProgress | null = null;
    if (value.progress !== null) {
      progress = parseAiProgress(value.progress);
      if (!progress) return null;
    }
    return {
      kind: 'connecting',
      step: value.step as AiConnectionStep,
      verificationCode: value.verificationCode as string | null,
      progress,
    };
  }

  if (value.kind === 'ready') {
    if (!hasExactKeys(value, ['kind', 'provider', 'model', 'activeRequests'])) return null;
    const provider = value.provider;
    if (!isRecord(provider)) return null;
    if (!hasExactKeys(provider, ['name', 'version', 'mode'])) return null;
    if (!isBoundedString(provider.name, HOST_WIRE_LIMITS.labelCharacters, 1)) return null;
    if (
      provider.version !== null &&
      !isBoundedString(provider.version, HOST_WIRE_LIMITS.labelCharacters)
    ) {
      return null;
    }
    if (typeof provider.mode !== 'string' || !PROVIDER_MODES.has(provider.mode)) return null;
    if (!isNonNegativeInteger(value.activeRequests, AI_WIRE_LIMITS.messageEntries)) return null;
    let model: AiModelInfo | null = null;
    if (value.model !== null) {
      model = parseAiModelInfo(value.model);
      if (!model) return null;
    }
    return {
      kind: 'ready',
      provider: {
        name: provider.name,
        version: provider.version as string | null,
        mode: provider.mode as 'installed' | 'hosted' | 'remote',
      },
      model,
      activeRequests: value.activeRequests,
    };
  }

  if (value.kind === 'error') {
    if (!hasExactKeys(value, ['kind', 'error', 'retryable'])) return null;
    if (typeof value.retryable !== 'boolean') return null;
    const error = parseAiError(value.error);
    return error ? { kind: 'error', error, retryable: value.retryable } : null;
  }

  return null;
}

export function parseAiPreferences(value: unknown): AiPreferences | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['enabled', 'model', 'reviewMode'])) return null;
  if (typeof value.enabled !== 'boolean') return null;
  if (
    value.model !== null &&
    !isBoundedString(value.model, HOST_WIRE_LIMITS.identifierCharacters, 1)
  ) {
    return null;
  }
  if (typeof value.reviewMode !== 'string' || !REVIEW_MODES.has(value.reviewMode)) return null;
  return {
    enabled: value.enabled,
    model: value.model as string | null,
    reviewMode: value.reviewMode as AiReviewMode,
  };
}

/** Parse a partial update. An empty patch is valid and means "change nothing". */
export function parseAiPreferencesPatch(value: unknown): AiPreferencesPatch | null {
  if (!isRecord(value)) return null;
  if (!hasKeysWithin(value, [], ['enabled', 'model', 'reviewMode'])) return null;
  const patch: { enabled?: boolean; model?: string | null; reviewMode?: AiReviewMode } = {};
  if (Object.prototype.hasOwnProperty.call(value, 'enabled')) {
    if (typeof value.enabled !== 'boolean') return null;
    patch.enabled = value.enabled;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'model')) {
    if (
      value.model !== null &&
      !isBoundedString(value.model, HOST_WIRE_LIMITS.identifierCharacters, 1)
    ) {
      return null;
    }
    patch.model = value.model as string | null;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'reviewMode')) {
    if (typeof value.reviewMode !== 'string' || !REVIEW_MODES.has(value.reviewMode)) return null;
    patch.reviewMode = value.reviewMode as AiReviewMode;
  }
  return patch;
}
