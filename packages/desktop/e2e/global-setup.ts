/**
 * Stage the embedding model's tokenizer before the source suite runs.
 *
 * The suite embeds with a stand-in utility (`fake-embedding-utility.cjs`)
 * that needs no model, but the workspace index only chunks for semantic
 * search when the host hands it the profile's tokenizer: without one, search
 * stays lexical and every "find by meaning" test sees nothing to prepare.
 * The main process reads the tokenizer from the staged model when present,
 * which a machine that once packaged the app has and a fresh checkout (CI)
 * does not. Only the two tokenizer files are staged here, not the 133 MB
 * model; packaging stages the rest into the same place and keeps these.
 */

import { createRequire } from 'node:module';

interface PinnedModelFile {
  readonly path: string;
  readonly unversioned?: boolean;
}

interface EmbeddingModelManifest {
  readonly files: readonly PinnedModelFile[];
}

interface EmbeddingModelStager {
  stageEmbeddingModel(options: { manifest: EmbeddingModelManifest }): Promise<unknown>;
}

const TOKENIZER_FILES = new Set(['tokenizer.json', 'tokenizer_config.json']);

const require = createRequire(import.meta.url);

export default async function globalSetup(): Promise<void> {
  const manifest = require('../embedding-model.json') as EmbeddingModelManifest;
  const { stageEmbeddingModel } =
    require('../scripts/stage-embedding-model.cjs') as EmbeddingModelStager;
  await stageEmbeddingModel({
    manifest: {
      ...manifest,
      files: manifest.files.filter((file) => TOKENIZER_FILES.has(file.path) && !file.unversioned),
    },
  });
}
