/**
 * Validation for every AI value that crosses a privileged boundary.
 *
 * The parsers DocBlocks shares with other apps are Gezel's app kit port,
 * re-exported here; change them in the kit. What is DocBlocks' own stays here:
 * the fact check, preferences with `reviewMode`, and chat requests limited to
 * DocBlocks' five purposes.
 */
import {
  AI_WIRE_LIMITS as KIT_AI_WIRE_LIMITS,
  parseAiChatRequest as parseKitAiChatRequest,
} from '@bendyline/gezel-app-kit';
import { HOST_WIRE_LIMITS, isBoundedString } from './wire-policy.js';
import type {
  AiChatPurpose,
  AiChatRequest,
  AiFactCheck,
  AiFactCheckRequest,
  AiFactCheckSentence,
  AiPreferences,
  AiPreferencesPatch,
  AiReviewMode,
} from './ai.js';

export {
  parseAiChatEvent,
  parseAiChatKnowledge,
  parseAiChatProgress,
  parseAiError,
  parseAiModelDocbench,
  parseAiModelDownloadInfo,
  parseAiModelDownloadInfoList,
  parseAiModelInfo,
  parseAiModelInfoList,
  parseAiModelInstallEvent,
  parseAiProgress,
  parseAiStatus,
  parseAiWorkspacePassages,
} from '@bendyline/gezel-app-kit';

/**
 * Bounds for the AI boundary: the kit's, plus DocBlocks' fact check.
 *
 * These are deliberately separate from `HOST_WIRE_LIMITS`: a prompt is not a
 * document, and a delta is not a label. Sizing them together would mean either
 * a 20 MiB prompt or a 2 KiB completion.
 */
export const AI_WIRE_LIMITS = Object.freeze({
  ...KIT_AI_WIRE_LIMITS,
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
});

const CHAT_PURPOSES: ReadonlySet<string> = new Set<AiChatPurpose>([
  'write',
  'review',
  'illustrate',
  'study',
  'chat',
]);
const REVIEW_MODES: ReadonlySet<string> = new Set<AiReviewMode>(['off', 'explicit', 'implicit']);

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

function isNonNegativeInteger(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum;
}

function isChatPurpose(value: string): value is AiChatPurpose {
  return CHAT_PURPOSES.has(value);
}

/**
 * Parse a renderer-originated chat request: the kit's checks, which bound the
 * prompt by its total and not only per message, for one of DocBlocks' own
 * purposes.
 */
export function parseAiChatRequest(value: unknown): AiChatRequest | null {
  const request = parseKitAiChatRequest(value);
  if (!request || !isChatPurpose(request.purpose)) return null;
  return { ...request, purpose: request.purpose };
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
