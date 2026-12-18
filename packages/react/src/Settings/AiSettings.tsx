/**
 * The AI section of the app Settings dialog.
 *
 * It talks only to `DocBlocksHostAiAPI`, which provider sits behind it is the
 * host's business, and shows the one thing a person needs at each step: why
 * AI is not available, the code to type while an optional standalone-provider
 * connection is pending, or which model is in use.
 *
 * The controls are Gezel's app kit (`@bendyline/gezel-app-kit/react`), drawn
 * in DocBlocks' words and styles; the knowledge catalogs and image models are
 * DocBlocks' own sections inside it.
 */

import {
  type AiKitLabels,
  AiProvider,
  AiSettings,
  type AiSettingsState,
} from '@bendyline/gezel-app-kit/react';
import type { AiModelDocbench, DocBlocksHostAiAPI } from '@bendyline/docblocks/host';
import { holdScreenWakeLock } from '../hooks/screen-wake-lock.js';
import { AiImageSettings } from './AiImageSettings.js';
import { AiKnowledgeSettings } from './AiKnowledgeSettings.js';

export interface AiSettingsControlsProps {
  ai: DocBlocksHostAiAPI;
}

/** docbench families in the benchmark's order, in the words Settings uses. */
const DOCBENCH_FAMILIES: ReadonlyArray<readonly [string, string]> = [
  ['review', 'review'],
  ['writing', 'writing'],
  ['visuals', 'pictures'],
  ['presentations', 'slides'],
  ['study', 'study aids'],
  ['narration', 'narration'],
];

/**
 * "Docbench 81 for document work: review 72, writing 90, …": what the
 * measured score covers, so a reader can weigh the part they use most.
 */
function docbenchSentence(docbench: AiModelDocbench): string {
  const families = DOCBENCH_FAMILIES.flatMap(([id, words]) => {
    const score = docbench.families[id];
    return score === undefined ? [] : [`${words} ${Math.round(score)}`];
  });
  return `Docbench ${Math.round(docbench.score)} for document work${families.length > 0 ? `: ${families.join(', ')}` : ''}`;
}

/**
 * Models scoring under this on docbench get a caution beside the picker: in
 * docbench runs they miss too much in a review, and their suggestions are
 * too weak to recommend them without saying so.
 */
const LOW_DOCBENCH_SCORE = 70;

const DOCBLOCKS_AI_LABELS: Partial<AiKitLabels> = {
  appName: 'DocBlocks',
  enableHint: () =>
    'DocBlocks can offer AI features that run entirely on this device — no account needed. Model downloads start only when you choose to add one.',
  statusConnectedTo: (name, version) =>
    `Connected to ${name.replace(/gezel/gi, 'AI')}${version ? ` ${version}` : ''}.`,
  connectProvider: () => 'Connect to Gezel',
  recommendedHint: (model) =>
    model.docbench
      ? 'The best docbench score for document work among the models that fit this device.'
      : 'Recommended for this device.',
  measuredScore: (docbench) => `docbench ${Math.round(docbench.score)}`,
  measuredDetail: docbenchSentence,
  lowScoreWarning: {
    below: LOW_DOCBENCH_SCORE,
    message:
      'This model has a lower-end DocBench score, and may not give good review or content recommendations.',
  },
};

/** The sections DocBlocks adds while AI is ready: knowledge catalogs and image models. */
function DocBlocksAiSections({
  ai,
  settings,
}: {
  ai: DocBlocksHostAiAPI;
  settings: AiSettingsState;
}) {
  if (settings.status?.kind !== 'ready') return null;
  const mode = settings.status.provider.mode;
  // Keyed by provider so a switch starts each section afresh. The keys are
  // siblings, so each needs its own prefix: a shared key makes React
  // duplicate the sections on every status update.
  return (
    <>
      {ai.knowledge && <AiKnowledgeSettings key={`knowledge-${mode}`} knowledge={ai.knowledge} />}
      {ai.images && <AiImageSettings key={`images-${mode}`} images={ai.images} />}
    </>
  );
}

export function AiSettingsControls({ ai }: AiSettingsControlsProps) {
  return (
    <AiProvider host={ai} labels={DOCBLOCKS_AI_LABELS} holdAwake={holdScreenWakeLock}>
      <AiSettings>{(settings) => <DocBlocksAiSections ai={ai} settings={settings} />}</AiSettings>
    </AiProvider>
  );
}
