/** AI preferences persisted in the desktop settings file. */

import type { AiPreferences } from '@bendyline/docblocks/host';

import type { PersistedAiSettings, Settings } from '../settings-schema.js';
import type { KitPreferenceStore } from '@bendyline/gezel-app-kit/host';

import { DEFAULT_AI_PREFERENCES } from './ai-host.js';

export function aiPreferencesFromSettings(settings: Pick<Settings, 'ai'>): AiPreferences {
  const stored = settings.ai;
  if (!stored) return DEFAULT_AI_PREFERENCES;
  return {
    enabled: stored.enabled,
    model: stored.model ?? null,
    reviewMode: stored.reviewMode ?? DEFAULT_AI_PREFERENCES.reviewMode,
  };
}

export function aiSettingsFromPreferences(preferences: AiPreferences): PersistedAiSettings {
  return {
    enabled: preferences.enabled,
    ...(preferences.model === null ? {} : { model: preferences.model }),
    reviewMode: preferences.reviewMode,
  };
}

export interface SettingsAccess {
  read(): Promise<Settings>;
  update(update: (settings: Settings) => Settings | void): Promise<Settings>;
}

export function createSettingsAiPreferenceStore(settings: SettingsAccess): KitPreferenceStore {
  return {
    async read() {
      return aiPreferencesFromSettings(await settings.read());
    },
    async write(preferences) {
      // The kit carries DocBlocks' own keys through; anything missing reads as its default.
      await settings.update((draft) => {
        draft.ai = aiSettingsFromPreferences({ ...DEFAULT_AI_PREFERENCES, ...preferences });
      });
    },
  };
}
