/**
 * Translate the provider's model listing into `AiModelInfo`.
 *
 * Gezel's `/v1/models` lists two kinds of entry: the user's gezels (personas,
 * `owned_by: 'gezel'`), led by the one Gezel falls back to for an unknown
 * model, and then raw provider models as `<provider>:<model>`. DocBlocks
 * offers both; the fallback gezel is the default because it is the choice the
 * user already made in Gezel for connected apps.
 */

import {
  AI_TURN_LIMITS,
  AI_WIRE_LIMITS,
  HOST_WIRE_LIMITS,
  isBoundedString,
  providerModelDocbench,
  providerModelIsSystem,
  providerModelRanking,
  sortModelDownloads,
} from '@bendyline/docblocks/host';
import type {
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
} from '@bendyline/docblocks/host';

/** The fields DocBlocks reads from one provider listing entry. */
export interface ProviderModelEntry {
  readonly id: string;
  readonly owned_by?: string;
  readonly context_window?: number;
  readonly name?: string;
  readonly role?: string;
  readonly is_fallback?: boolean;
  readonly availability?: 'available' | 'unavailable' | 'download-required' | 'downloading';
  readonly unavailable_reason?: string;
  readonly locality?: 'on-device' | 'network' | 'unknown';
  /** How the model becomes ready; a system value marks an OS model such as Apple's. */
  readonly preparation?: string;
  readonly download_bytes?: number;
  /**
   * Gezel's rating of a downloadable model against this machine. Unknown
   * until read: older Gezel builds send neither, and DocBlocks then keeps
   * the provider's order and offers every entry.
   */
  readonly fit?: unknown;
  readonly recommendation?: unknown;
  /** Whether the provider can run a tool turn on this model. Unknown until read. */
  readonly tool_loop?: unknown;
  /** The window the model runs with on this machine, in tokens. */
  readonly launch_context_window?: unknown;
  /**
   * The model's measured docbench result (DocBlocks' own work, 0–100), and
   * Gezel's ranking of the downloadable models by it among those that fit.
   * Absent from Gezel builds that predate docbench and for unmeasured models.
   */
  readonly docbench?: unknown;
  readonly docbench_recommendation?: unknown;
}

function bound(text: string, limit: number): string {
  const clean = text.replaceAll('\0', '').trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

function boundLabel(label: string): string {
  return bound(label, HOST_WIRE_LIMITS.labelCharacters);
}

const RUNNABLE_FIT_TIERS: ReadonlySet<unknown> = new Set(['fits', 'fits-offload', 'tight']);

/**
 * The provider's fit verdict: `too-big` when this machine cannot hold the
 * model, null when the provider sent none this side can read.
 */
function fitOf(entry: ProviderModelEntry): AiModelFit | 'too-big' | null {
  const fit = entry.fit;
  if (typeof fit !== 'object' || fit === null) return null;
  const { tier, label, detail } = fit as Record<string, unknown>;
  if (tier === 'too-big') return 'too-big';
  if (!RUNNABLE_FIT_TIERS.has(tier) || typeof label !== 'string' || typeof detail !== 'string') {
    return null;
  }
  const shortLabel = boundLabel(label);
  if (!shortLabel) return null;
  return {
    tier: tier as AiModelFit['tier'],
    label: shortLabel,
    detail: bound(detail, HOST_WIRE_LIMITS.messageCharacters),
  };
}

/** `{ docbench }` when the entry carries a valid result; malformed results are dropped. */
function docbenchOf(entry: ProviderModelEntry): { docbench?: AiModelDocbench } {
  const docbench = providerModelDocbench(entry);
  return docbench ? { docbench } : {};
}

function providerOf(entry: ProviderModelEntry): string | null {
  if (entry.owned_by === 'gezel') return null;
  const separator = entry.id.indexOf(':');
  return separator > 0 ? entry.id.slice(0, separator) : (entry.owned_by ?? null);
}

function labelFor(entry: ProviderModelEntry): string {
  if (entry.owned_by === 'gezel') {
    const name = entry.name?.trim();
    if (!name) return entry.id;
    const role = entry.role?.trim();
    return role && role.toLowerCase() !== name.toLowerCase() ? `${name} (${role})` : name;
  }
  const name = entry.name?.trim();
  if (name && name !== entry.id) return name;
  const provider = providerOf(entry);
  const model = provider ? entry.id.slice(provider.length + 1) : entry.id;
  return provider && model ? `${model} · ${provider}` : entry.id;
}

function tokenWindow(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= AI_WIRE_LIMITS.contextWindowCeiling
    ? value
    : null;
}

function contextWindowOf(entry: ProviderModelEntry): number | null {
  return tokenWindow(entry.context_window);
}

/** What the provider says about tool turns on a model, when it says so readably. */
function toolTurnsOf(entry: ProviderModelEntry): Pick<AiModelInfo, 'toolTurns'> {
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

function launchWindowOf(entry: ProviderModelEntry): Pick<AiModelInfo, 'launchContextWindow'> {
  const value = tokenWindow(entry.launch_context_window);
  return value === null ? {} : { launchContextWindow: value };
}

/**
 * Keep every entry that can cross the wire, in provider order, deduplicated
 * and capped. Exactly one entry is marked default when the list is non-empty:
 * the provider's fallback, or the first entry when it names none.
 */
export function toAiModelList(
  entries: readonly ProviderModelEntry[],
  options: {
    /**
     * False when this connection cannot run a tool turn, whatever the provider
     * says its models can do (an SDK that predates turns, talking to a
     * provider that has them). No model then offers one.
     */
    readonly toolTurns?: boolean;
  } = {},
): AiModelInfo[] {
  const seen = new Set<string>();
  const accepted: Array<{ entry: ProviderModelEntry; label: string }> = [];
  for (const entry of entries) {
    if (accepted.length >= AI_WIRE_LIMITS.modelEntries) break;
    if (entry.availability === 'download-required' || entry.availability === 'downloading') {
      continue;
    }
    if (!isBoundedString(entry.id, HOST_WIRE_LIMITS.identifierCharacters, 1)) continue;
    if (seen.has(entry.id)) continue;
    const label = boundLabel(labelFor(entry));
    if (!label) continue;
    seen.add(entry.id);
    accepted.push({ entry, label });
  }

  const fallbackIndex = accepted.findIndex(({ entry }) => entry.is_fallback === true);
  const firstReady = accepted.findIndex(({ entry }) => entry.availability !== 'unavailable');
  const defaultIndex = fallbackIndex >= 0 ? fallbackIndex : firstReady;
  return accepted.map(({ entry, label }, index) => {
    return {
      id: entry.id,
      label,
      // Locality is an SDK capability, never a guess from a provider name.
      local: entry.locality === 'on-device',
      contextWindow: contextWindowOf(entry),
      isDefault: index === defaultIndex,
      ...docbenchOf(entry),
      ...(providerModelIsSystem(entry) ? { system: true } : {}),
      ...(options.toolTurns === false ? {} : toolTurnsOf(entry)),
      ...launchWindowOf(entry),
      ...(entry.availability === 'unavailable'
        ? {
            availability: 'unavailable' as const,
            ...(entry.unavailable_reason
              ? { unavailableReason: boundLabel(entry.unavailable_reason) }
              : {}),
          }
        : {}),
    };
  });
}

/**
 * Keep the bounded, explicitly downloadable part of a provider listing that
 * can run on this device, best match first. A model the provider rates too
 * big for this machine is dropped: offering it would be a download that
 * never loads.
 */
export function toAiModelDownloadList(
  entries: readonly ProviderModelEntry[],
): AiModelDownloadInfo[] {
  const seen = new Set<string>();
  const models: AiModelDownloadInfo[] = [];
  for (const entry of entries) {
    if (models.length >= AI_WIRE_LIMITS.modelEntries) break;
    if (entry.availability !== 'download-required' && entry.availability !== 'downloading') {
      continue;
    }
    if (!isBoundedString(entry.id, HOST_WIRE_LIMITS.identifierCharacters, 1)) continue;
    if (seen.has(entry.id)) continue;
    const fit = fitOf(entry);
    if (fit === 'too-big') continue;
    const label = boundLabel(labelFor(entry));
    if (!label) continue;
    const bytes = entry.download_bytes;
    seen.add(entry.id);
    models.push({
      id: entry.id,
      label,
      contextWindow: contextWindowOf(entry),
      downloadBytes:
        typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null,
      state: entry.availability,
      fit,
      ...providerModelRanking(entry),
      ...docbenchOf(entry),
    });
  }
  return sortModelDownloads(models);
}

/** The user's preferred model when the provider still offers it, else the default. */
export function selectModel(
  models: readonly AiModelInfo[],
  preferred: string | null,
): AiModelInfo | null {
  const ready = models.filter(
    (model) =>
      model.availability !== 'unavailable' &&
      model.availability !== 'download-required' &&
      model.availability !== 'downloading',
  );
  if (preferred) {
    const match = ready.find((model) => model.id === preferred);
    if (match) return match;
  }
  return ready.find((model) => model.isDefault) ?? ready[0] ?? null;
}
