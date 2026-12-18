import { expect } from 'chai';

import { modelShortName } from '../src/Ai/model-name.js';

describe('model short names', () => {
  it('drops a trailing parenthetical of sizes and quantizations', () => {
    expect(modelShortName('Inkling 2 Mini (26B-A3B, NVFP4)')).to.equal('Inkling 2 Mini');
    expect(modelShortName('Gemma 4 (26B, MoE, Q4)')).to.equal('Gemma 4');
    expect(modelShortName('Qwen 3.8 Flash Next (180B-A6B, IQ2_XXS/Q2_K, DS4)')).to.equal(
      'Qwen 3.8 Flash Next',
    );
    expect(modelShortName('DeepSeek V4 Flash (mixed 2/4-bit)')).to.equal('DeepSeek V4 Flash');
    expect(modelShortName('FLUX.2 Klein 4B (Q4)')).to.equal('FLUX.2 Klein 4B');
  });

  it('keeps a parenthetical that says something in words', () => {
    expect(modelShortName('Whisper base (English)')).to.equal('Whisper base (English)');
    expect(modelShortName('Gemini Nano (Android ML Kit)')).to.equal('Gemini Nano (Android ML Kit)');
    expect(modelShortName('Kokoro (English voices)')).to.equal('Kokoro (English voices)');
  });

  it('keeps names with no parenthetical, or nothing else', () => {
    expect(modelShortName('Talkie 1930')).to.equal('Talkie 1930');
    expect(modelShortName('SDXL Turbo')).to.equal('SDXL Turbo');
    expect(modelShortName('(Q4)')).to.equal('(Q4)');
  });
});
