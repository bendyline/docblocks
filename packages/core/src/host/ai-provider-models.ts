/**
 * Reading Gezel's model ratings into the AI wire types.
 *
 * Every host that lists Gezel models for Settings (the desktop connector, the
 * mobile host) reads the same three things from each entry: Gezel's general
 * `recommendation`, its `docbench_recommendation` (the same question ranked
 * by measured quality on DocBlocks' own work), and the `docbench` result.
 * They read them here, so the two surfaces cannot disagree about which
 * ranking wins or what a malformed field becomes.
 */

import type { AiModelDocbench, AiModelDownloadInfo, AiModelInfo } from './ai.js';
import { AI_TURN_LIMITS } from './ai-turns.js';
import { AI_WIRE_LIMITS, parseAiModelDocbench } from './ai-wire-policy.js';

/** How a provider rates one model for this device. */
export interface ProviderModelRanking {
  /** 0–100, or null when the provider sent no usable rating. */
  readonly score: number | null;
  readonly recommended: boolean;
}

/** The rating fields a Gezel model entry may carry; unknown until read. */
export interface ProviderModelRatings {
  /** The entry's model id; it names Apple's model, which Gezel does not rate. */
  readonly id?: unknown;
  readonly recommendation?: unknown;
  readonly docbench_recommendation?: unknown;
  readonly docbench?: unknown;
}

/** Apple Foundation Models' id in every Gezel listing, desktop and mobile. */
const APPLE_FOUNDATION_MODELS_ID = 'apple-foundation-models:apple-foundation-models';

/**
 * Apple's on-device model as docbench measured it: version 0.2.2, public
 * fixtures, macOS 27.2 on an M5 Max, judged by Claude Opus 5.5 (Gezel round
 * `docbench-mac-public-2026-11-12`; the holdout round scored 56.5). Gezel
 * publishes docbench only into the catalog models it downloads, so its Apple
 * entry carries none, and Settings showed every model's score but Apple's.
 * Gezel's own result wins once it sends one. The band is this round's, where
 * the cloud references set the top. Rerun and update this on a docbench
 * version that changes scores, or a new Apple model.
 */
const APPLE_FOUNDATION_MODELS_DOCBENCH: AiModelDocbench = {
  score: 54.4,
  band: 6,
  version: '0.2.2',
  families: {
    review: 25.8,
    writing: 78.5,
    visuals: 44.9,
    presentations: 72.7,
    study: 55.4,
    narration: 74.9,
  },
};

function readRanking(value: unknown): ProviderModelRanking | null {
  if (typeof value !== 'object' || value === null) return null;
  const { score, recommended } = value as Record<string, unknown>;
  return {
    score:
      typeof score === 'number' && Number.isInteger(score) && score >= 0 && score <= 100
        ? score
        : null,
    recommended: recommended === true,
  };
}

/**
 * Gezel's rating of a model for this device. The docbench ranking wins when
 * Gezel sent one (it does once anything in the catalog is measured): it
 * measures the document work DocBlocks asks of a model, while the general
 * ranking weighs a curated score for Gezel's own project work.
 */
export function providerModelRanking(entry: ProviderModelRatings): ProviderModelRanking {
  return (
    readRanking(entry.docbench_recommendation) ??
    readRanking(entry.recommendation) ?? { score: null, recommended: false }
  );
}

/**
 * The model's docbench result, bounded as it must be to cross the host
 * boundary; undefined when absent or malformed. A result without family
 * scores still reads, with none. Apple's model, which Gezel does not rate,
 * reads as DocBlocks measured it.
 */
export function providerModelDocbench(entry: ProviderModelRatings): AiModelDocbench | undefined {
  return (
    readDocbench(entry.docbench) ??
    (entry.id === APPLE_FOUNDATION_MODELS_ID ? APPLE_FOUNDATION_MODELS_DOCBENCH : undefined)
  );
}

function readDocbench(value: unknown): AiModelDocbench | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { score, band, version, families } = value as Record<string, unknown>;
  return (
    parseAiModelDocbench({
      score,
      band,
      version,
      families: families === undefined ? {} : families,
    }) ?? undefined
  );
}

/**
 * Whether the operating system supplies this model (Apple Foundation Models)
 * instead of weights the app downloads: Gezel reports that as a system
 * `preparation`. An entry from a Gezel that predates the field reads false.
 */
export function providerModelIsSystem(entry: { readonly preparation?: unknown }): boolean {
  return entry.preparation === 'system-download' || entry.preparation === 'system-settings';
}

function tokenWindow(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= AI_WIRE_LIMITS.contextWindowCeiling
    ? value
    : null;
}

/**
 * What the provider says about tool turns on a model (`tool_loop`), when it
 * says so readably. A Gezel older than tool turns lists none, and neither does
 * a phone for a model it cannot run one on.
 */
export function providerModelToolTurns(entry: {
  readonly tool_loop?: unknown;
}): Pick<AiModelInfo, 'toolTurns'> {
  const value = entry.tool_loop;
  if (typeof value !== 'object' || value === null) return {};
  const {
    supported,
    transcript,
    max_tools: maxTools,
    reliability,
  } = value as Record<string, unknown>;
  if (typeof supported !== 'boolean') return {};
  return {
    toolTurns: {
      supported,
      maxTools:
        typeof maxTools === 'number' && Number.isInteger(maxTools) && maxTools >= 0
          ? Math.min(maxTools, AI_TURN_LIMITS.tools)
          : 0,
      transcript: transcript === 'text' ? 'text' : 'wire',
      reliability:
        reliability === 'verified' || reliability === 'failed' ? reliability : 'unverified',
    },
  };
}

/** The window the model runs with on this device (`launch_context_window`), when readable. */
export function providerModelLaunchWindow(entry: {
  readonly launch_context_window?: unknown;
}): Pick<AiModelInfo, 'launchContextWindow'> {
  const value = tokenWindow(entry.launch_context_window);
  return value === null ? {} : { launchContextWindow: value };
}

/**
 * Models DocBlocks never recommends, whatever the provider's ranking says.
 *
 * Nanbeige 4.2 (3B) tops the phone ranking on a 6 GB iPhone by docbench and
 * download size, then fails to run there: its 22 layers run twice with
 * separate context caches, so it needs far more memory than its 2.5 GiB
 * download suggests, and Gezel's mobile fit check sizes the cache from the
 * download alone. It stays in the picker, unrated; it is never the one-tap
 * recommendation. Drop this once Gezel's fit accounts for it.
 */
const NEVER_RECOMMENDED = /nanbeige/i;

/** The fields `sortModelDownloads` reads; `label` names the model when its id does not. */
type RankedDownload = Pick<AiModelDownloadInfo, 'id' | 'recommended' | 'score'> & {
  readonly label?: string;
};

function neverRecommended(model: RankedDownload): boolean {
  return NEVER_RECOMMENDED.test(model.id) || NEVER_RECOMMENDED.test(model.label ?? '');
}

/**
 * Unrate the models DocBlocks never recommends. When one of them was the
 * provider's recommendation, the best-scored remaining model takes its place
 * and the other scores are rescaled against it, as the provider rates them.
 */
function withoutNeverRecommended<T extends RankedDownload>(models: readonly T[]): T[] {
  if (!models.some(neverRecommended)) return [...models];
  const lostRecommendation = models.some((model) => model.recommended && neverRecommended(model));
  const kept = models.map((model) =>
    neverRecommended(model) ? { ...model, recommended: false, score: null } : model,
  );
  if (!lostRecommendation || kept.some((model) => model.recommended)) return kept;
  const best = kept.reduce<T | null>(
    (top, model) => (model.score !== null && model.score > (top?.score ?? 0) ? model : top),
    null,
  );
  const bestScore = best?.score;
  if (!best || !bestScore) return kept;
  return kept.map((model) =>
    model === best
      ? { ...model, recommended: true, score: 100 }
      : model.score === null
        ? model
        : { ...model, score: Math.min(99, Math.round((100 * model.score) / bestScore)) },
  );
}

/**
 * Best match first: the recommendation, then by score. Unrated entries keep
 * the provider's order. Models DocBlocks never recommends are unrated first.
 */
export function sortModelDownloads<T extends RankedDownload>(models: readonly T[]): T[] {
  return withoutNeverRecommended(models).sort(
    (a, b) => Number(b.recommended) - Number(a.recommended) || (b.score ?? -1) - (a.score ?? -1),
  );
}
