import { expect } from 'chai';
import {
  AI_WIRE_LIMITS,
  parseAiChatEvent,
  parseAiModelDownloadInfoList,
  parseAiModelInfoList,
  parseAiTurnEvent,
} from '@bendyline/docblocks/host';

import { selectModel } from '@bendyline/gezel-app-kit';
import {
  toAiModelDownloadList as kitDownloadList,
  toAiModelList as kitModelList,
  type KitModelEntry,
} from '@bendyline/gezel-app-kit/host';
import { DOCBLOCKS_MODEL_POLICY } from '../main/ai/ai-host.js';

/** The app kit's listing, with DocBlocks' model policy, as its AI host reads it. */
const toAiModelList = (entries: readonly object[]) =>
  kitModelList(entries as readonly KitModelEntry[], { policy: DOCBLOCKS_MODEL_POLICY });
const toAiModelDownloadList = (entries: readonly object[]) =>
  kitDownloadList(entries as readonly KitModelEntry[], { policy: DOCBLOCKS_MODEL_POLICY });
import { aiError, AiHostError, refusedRequest, toAiError } from '../main/ai/ai-errors.js';

describe('desktop AI model listing', () => {
  it('labels gezels and provider models, and marks the fallback as default', () => {
    const models = toAiModelList([
      { id: 'gezel:router', owned_by: 'gezel', name: 'Meester', role: 'router' },
      { id: 'gezel:writer', owned_by: 'gezel', name: 'Writer', role: 'writer', is_fallback: true },
      {
        id: 'llama-cpp:qwen3-4b',
        owned_by: 'llama-cpp',
        locality: 'on-device',
        context_window: 32_768,
      },
      { id: 'anthropic:claude-sonnet-5', owned_by: 'anthropic', context_window: 200_000 },
    ]);
    expect(models).to.deep.equal([
      {
        id: 'gezel:router',
        label: 'Meester (router)',
        local: false,
        contextWindow: null,
        isDefault: false,
      },
      { id: 'gezel:writer', label: 'Writer', local: false, contextWindow: null, isDefault: true },
      {
        id: 'llama-cpp:qwen3-4b',
        label: 'qwen3-4b · llama-cpp',
        local: true,
        contextWindow: 32_768,
        isDefault: false,
      },
      {
        id: 'anthropic:claude-sonnet-5',
        label: 'claude-sonnet-5 · anthropic',
        local: false,
        contextWindow: 200_000,
        isDefault: false,
      },
    ]);
    // Whatever the provider sends, the result must cross the wire.
    expect(parseAiModelInfoList(models)).to.deep.equal(models);
  });

  it('claims on-device only when the SDK explicitly reports that locality', () => {
    const local = toAiModelList([
      { id: 'mlx:gemma4-e4b', owned_by: 'mlx', locality: 'on-device' },
      { id: 'ollama:llama3.1:8b', owned_by: 'ollama', locality: 'network' },
      { id: 'llama-cpp:unknown', owned_by: 'llama-cpp' },
      { id: 'copilot:gpt-5', owned_by: 'copilot' },
    ]).map((model) => [model.id, model.local]);
    expect(local).to.deep.equal([
      ['mlx:gemma4-e4b', true],
      ['ollama:llama3.1:8b', false],
      ['llama-cpp:unknown', false],
      ['copilot:gpt-5', false],
    ]);
  });

  it('keeps an unavailable system model visible and selects only a ready alternative', () => {
    const models = toAiModelList([
      {
        id: 'system:future-model',
        name: 'System AI',
        locality: 'on-device',
        availability: 'unavailable',
        unavailable_reason: 'Enable system AI.',
      },
      { id: 'local:writer', locality: 'on-device', availability: 'available' },
    ]);
    expect(models[0]).to.include({
      label: 'System AI',
      availability: 'unavailable',
      unavailableReason: 'Enable system AI.',
      local: true,
    });
    expect(selectModel(models, 'system:future-model')?.id).to.equal('local:writer');
    expect(parseAiModelInfoList(models)).to.deep.equal(models);
  });

  it('marks an operating-system model so Settings still recommends a download', () => {
    const models = toAiModelList([
      {
        id: 'apple-foundation-models:apple-foundation-models',
        name: 'Apple Foundation Models',
        locality: 'on-device',
        availability: 'available',
        preparation: 'system-settings',
      },
      {
        id: 'llama-cpp:writer',
        locality: 'on-device',
        availability: 'available',
        preparation: 'app-download',
      },
      { id: 'gezel:older', availability: 'available' },
    ]);
    expect(models.map((model) => model.system)).to.deep.equal([true, undefined, undefined]);
    expect(parseAiModelInfoList(models)).to.deep.equal(models);
    // Gezel does not rate Apple's model; Settings shows DocBlocks' measurement.
    expect(models.map((model) => model.docbench?.version)).to.deep.equal([
      '0.2.2',
      undefined,
      undefined,
    ]);
  });

  it('defaults to the first entry when the provider names no fallback', () => {
    const models = toAiModelList([{ id: 'llama-cpp:a' }, { id: 'llama-cpp:b' }]);
    expect(models.map((model) => model.isDefault)).to.deep.equal([true, false]);
  });

  // A model read "Qwen 3.5 (0.8B, Q4)" in the download list and
  // "qwen3.5-0.8b-q4 · llama-cpp" once installed, in the picker and in every
  // "Generated with" line. Gezel now names installed models too.
  it('shows an installed model by the name its provider gives it, else by its id', () => {
    const models = toAiModelList([
      {
        id: 'llama-cpp:qwen3.5-0.8b-q4',
        owned_by: 'llama-cpp',
        name: 'Qwen 3.5 (0.8B, Q4)',
        availability: 'available',
      },
      { id: 'llama-cpp:custom-gguf', owned_by: 'llama-cpp', availability: 'available' },
    ]);
    expect(models.map((model) => model.label)).to.deep.equal([
      'Qwen 3.5 (0.8B, Q4)',
      'custom-gguf · llama-cpp',
    ]);
  });

  it('drops entries that cannot cross the wire, duplicates, and anything past the cap', () => {
    const models = toAiModelList([
      { id: '' },
      { id: 'x'.repeat(300) },
      { id: 'bad\0id' },
      { id: 'llama-cpp:a', context_window: -1 },
      { id: 'llama-cpp:a' },
      ...Array.from({ length: AI_WIRE_LIMITS.modelEntries + 5 }, (_, index) => ({
        id: `llama-cpp:m${index}`,
      })),
    ]);
    expect(models).to.have.length(AI_WIRE_LIMITS.modelEntries);
    expect(models[0]).to.deep.include({ id: 'llama-cpp:a', contextWindow: null });
    expect(parseAiModelInfoList(models)).to.not.equal(null);
  });

  it('selects the preference when offered, else the default', () => {
    const models = toAiModelList([
      { id: 'gezel:writer', owned_by: 'gezel', name: 'Writer', is_fallback: true },
      { id: 'llama-cpp:a' },
    ]);
    expect(selectModel(models, 'llama-cpp:a')?.id).to.equal('llama-cpp:a');
    expect(selectModel(models, 'llama-cpp:gone')?.id).to.equal('gezel:writer');
    expect(selectModel(models, null)?.id).to.equal('gezel:writer');
    expect(selectModel([], 'llama-cpp:a')).to.equal(null);
  });

  it('separates installed models from downloadable catalog entries', () => {
    const entries = [
      { id: 'llama-cpp:installed', owned_by: 'llama-cpp', availability: 'available' as const },
      {
        id: 'llama-cpp:qwen',
        name: 'Qwen Local',
        owned_by: 'llama-cpp',
        availability: 'download-required' as const,
        context_window: 32_768,
        download_bytes: 4_000_000_000,
      },
    ];
    expect(toAiModelList(entries).map((model) => model.id)).to.deep.equal(['llama-cpp:installed']);
    const downloadable = toAiModelDownloadList(entries);
    expect(downloadable).to.deep.equal([
      {
        id: 'llama-cpp:qwen',
        label: 'Qwen Local',
        contextWindow: 32_768,
        downloadBytes: 4_000_000_000,
        state: 'download-required',
        fit: null,
        score: null,
        recommended: false,
      },
    ]);
    expect(parseAiModelDownloadInfoList(downloadable)).to.deep.equal(downloadable);
  });

  it("offers only downloads that fit this device, in the provider's rating order", () => {
    const download = (id: string, extra: Record<string, unknown> = {}) => ({
      id: `llama-cpp:${id}`,
      name: id,
      owned_by: 'llama-cpp',
      availability: 'download-required' as const,
      ...extra,
    });
    const fits = { tier: 'fits', label: 'fits in VRAM', detail: 'Runs fully on the GPU.' };
    const entries = [
      download('huge', {
        fit: { tier: 'too-big', label: 'may not fit', detail: 'Too big.' },
        recommendation: { score: 0, recommended: false },
      }),
      download('slow', {
        fit: { tier: 'tight', label: 'may run slowly', detail: 'Pages from RAM.' },
        recommendation: { score: 40, recommended: false },
      }),
      download('good', { fit: fits, recommendation: { score: 88, recommended: false } }),
      download('best', { fit: fits, recommendation: { score: 100, recommended: true } }),
      // A malformed rating is ignored rather than trusted, and sorts after rated ones.
      download('odd', { fit: { tier: 'huge' }, recommendation: { score: 'high' } }),
    ];
    const downloadable = toAiModelDownloadList(entries);
    expect(downloadable.map((model) => model.label)).to.deep.equal(['best', 'good', 'slow', 'odd']);
    expect(downloadable[0]).to.include({ score: 100, recommended: true });
    expect(downloadable[0]?.fit).to.deep.equal(fits);
    expect(downloadable[3]).to.include({ fit: null, score: null, recommended: false });
    expect(parseAiModelDownloadInfoList(downloadable)).to.deep.equal(downloadable);
  });

  it('ranks by measured document quality when Gezel sends it, and carries the score', () => {
    const fits = { tier: 'fits', label: 'fits in VRAM', detail: 'Runs fully on the GPU.' };
    const download = (id: string, extra: Record<string, unknown> = {}) => ({
      id: `llama-cpp:${id}`,
      name: id,
      owned_by: 'llama-cpp',
      availability: 'download-required' as const,
      fit: fits,
      ...extra,
    });
    const entries = [
      // Gezel's general pick, which DocBlocks' own ranking overrides.
      download('agentic', {
        recommendation: { score: 100, recommended: true },
        docbench_recommendation: { score: 60, recommended: false },
      }),
      download('writer', {
        recommendation: { score: 80, recommended: false },
        docbench_recommendation: { score: 100, recommended: true },
        docbench: { score: 81.2, band: 1, version: '0.2.1', families: { review: 72 } },
      }),
      // A malformed result is dropped rather than trusted.
      download('odd', {
        recommendation: { score: 70, recommended: false },
        docbench: { score: 'great', band: 1, version: '0.2.1' },
      }),
      // A result without family scores still crosses.
      download('bare', { docbench: { score: 50, band: 3, version: '0.2.1' } }),
    ];
    const downloadable = toAiModelDownloadList(entries);
    expect(downloadable.map((model) => model.label)).to.deep.equal([
      'writer',
      'odd',
      'agentic',
      'bare',
    ]);
    expect(downloadable[0]).to.include({ score: 100, recommended: true });
    expect(downloadable[0]?.docbench).to.deep.equal({
      score: 81.2,
      band: 1,
      version: '0.2.1',
      families: { review: 72 },
    });
    expect(downloadable[1]?.docbench).to.equal(undefined);
    expect(downloadable[3]?.docbench?.families).to.deep.equal({});
    expect(parseAiModelDownloadInfoList(downloadable)).to.deep.equal(downloadable);

    const installed = toAiModelList([
      {
        id: 'llama-cpp:writer',
        owned_by: 'llama-cpp',
        locality: 'on-device',
        docbench: { score: 81.2, band: 1, version: '0.2.1', families: {} },
      },
    ]);
    expect(installed[0]?.docbench?.score).to.equal(81.2);
    expect(parseAiModelInfoList(installed)).to.deep.equal(installed);
  });

  it('keeps the provider order when it rates nothing', () => {
    const entries = ['b', 'a', 'c'].map((id) => ({
      id: `llama-cpp:${id}`,
      name: id,
      owned_by: 'llama-cpp',
      availability: 'download-required' as const,
    }));
    expect(toAiModelDownloadList(entries).map((model) => model.label)).to.deep.equal([
      'b',
      'a',
      'c',
    ]);
  });
});

describe('desktop AI request refusals', () => {
  // The request Chat only sent before it stopped naming a search it had turned off.
  const refused = {
    messages: [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: 'my private question' },
    ],
    purpose: 'chat',
    knowledgeQuery: 'my private question',
    knowledgeCitations: true,
    searchKnowledge: false,
  };

  it('says the app is at fault and how to report it, in a code the renderer can act on', () => {
    const { error } = refusedRequest('chat', refused);
    expect(error.code).to.equal('invalid-request');
    expect(error.message).to.contain('problem in DocBlocks').and.contain('Report issue');
    expect(error.message).not.to.match(/wire|policy|schema|field/iu);
  });

  it('crosses to the renderer as an error event on either stream', () => {
    const { error } = refusedRequest('turn', refused);
    expect(parseAiChatEvent({ kind: 'error', error })).to.deep.equal({ kind: 'error', error });
    expect(parseAiTurnEvent({ kind: 'error', error })).to.deep.equal({ kind: 'error', error });
  });

  it('logs the shape that was refused and none of its text', () => {
    const { log } = refusedRequest('chat', refused);
    expect(log).to.equal(
      '[ai] refused a chat request the wire policy does not accept ' +
        '(knowledgeCitations=true, knowledgeQuery, messages[2], purpose, searchKnowledge=false)',
    );
    expect(log).not.to.contain('private');
    expect(refusedRequest('turn', null).log).to.contain('(object)');
    expect(refusedRequest('turn', 'x').log).to.contain('(string)');
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}\n`, i]));
    expect(refusedRequest('turn', many).log.split(',').length).to.equal(24);
    expect(refusedRequest('turn', many).log).not.to.contain('\n');
  });
});

describe('desktop AI error mapping', () => {
  const codeOf = (error: unknown) => toAiError(error).code;
  const sdk = (code: string, status?: number) =>
    Object.assign(new Error(`provider: ${code}`), { code, ...(status ? { status } : {}) });

  it('maps provider codes onto the host vocabulary', () => {
    expect(codeOf(sdk('daemon_not_running'))).to.equal('provider-unavailable');
    expect(codeOf(sdk('user_denied'))).to.equal('approval-denied');
    expect(codeOf(sdk('approval_timeout'))).to.equal('approval-timeout');
    expect(codeOf(sdk('grant_expired'))).to.equal('approval-expired');
    expect(codeOf(sdk('verification_code_handler_required'))).to.equal('approval-required');
    expect(codeOf(sdk('missing_scope:openai', 403))).to.equal('approval-required');
    expect(codeOf(sdk('already_connected', 409))).to.equal('already-connected');
    expect(codeOf(sdk('openai_endpoints_disabled', 403))).to.equal('inference-disabled');
    expect(codeOf(sdk('model_not_found', 404))).to.equal('model-unavailable');
    expect(codeOf(sdk('native_verification_failed'))).to.equal('runtime-missing');
    expect(codeOf(sdk('model_download_failed'))).to.equal('model-download-failed');
    expect(codeOf(sdk('model_not_ready'))).to.equal('model-unavailable');
    expect(codeOf(sdk('aborted'))).to.equal('cancelled');
    expect(codeOf(sdk('ERR_MODULE_NOT_FOUND'))).to.equal('runtime-missing');
  });

  it('falls back to HTTP status, network failures, and aborts', () => {
    expect(codeOf(Object.assign(new Error('HTTP 429'), { status: 429 }))).to.equal('rate-limited');
    expect(codeOf(Object.assign(new Error('HTTP 401'), { status: 401 }))).to.equal(
      'approval-required',
    );
    const refused = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    expect(codeOf(refused)).to.equal('provider-unavailable');
    expect(codeOf(Object.assign(new Error('aborted'), { name: 'AbortError' }))).to.equal(
      'cancelled',
    );
    expect(codeOf(new Error('something else'))).to.equal('unknown');
    expect(codeOf('not even an error')).to.equal('unknown');
  });

  it('shows the user a written sentence and keeps the provider text as detail', () => {
    const error = toAiError(sdk('user_denied'));
    expect(error.message).to.equal(
      'The AI connection was declined. Connect again in Settings to use AI.',
    );
    expect(error.detail).to.equal('provider: user_denied');
    expect(toAiError(new AiHostError('timeout', 'AI stopped responding.'))).to.deep.equal({
      code: 'timeout',
      message: 'AI stopped responding.',
    });
  });

  it('gives an unrecognized failure a short clue, code first, and keeps the whole text as detail', () => {
    const unknown =
      'AI could not complete this request. Try again, or choose another model in Settings.';
    const crash = sdk('engine_exited', 500);
    crash.message = 'llama-server exited with code 3221225781 before it was ready';
    const error = toAiError(crash);
    expect(error.code).to.equal('unknown');
    expect(error.message).to.equal(
      `${unknown} (Details: engine_exited: llama-server exited with…)`,
    );
    expect(error.detail).to.equal(crash.message);

    expect(toAiError(new Error('something\n  else')).message).to.equal(
      `${unknown} (Details: something else)`,
    );
    expect(toAiError(Object.assign(new Error('HTTP 500'), { status: 500 })).message).to.equal(
      `${unknown} (Details: HTTP 500)`,
    );
    const socket = new TypeError('fetch failed', {
      cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_BODY_TIMEOUT' }),
    });
    expect(toAiError(socket).message).to.equal(
      `${unknown} (Details: UND_ERR_BODY_TIMEOUT: fetch failed)`,
    );
    expect(toAiError({}).message).to.equal(unknown);
  });

  it("skips Gezel's catch-all provider_error so the clue is the engine's reason", () => {
    const unknown =
      'AI could not complete this request. Try again, or choose another model in Settings.';
    // Before the stream: HTTP 500 carrying the capacity broker's sentence.
    const memory = sdk('provider_error', 500);
    memory.message = 'There is not enough memory to run this model right now.';
    expect(toAiError(memory).message).to.equal(
      `${unknown} (Details: There is not enough memory to run this…)`,
    );
    // Mid-stream: an SSE error frame, which arrives with a code but no status.
    const crash = sdk('provider_error');
    crash.message = 'child exited (code=3221225477 signal=none) before becoming ready';
    expect(toAiError(crash).message).to.equal(
      `${unknown} (Details: child exited (code=3221225477 signal=no…)`,
    );
    const bare = sdk('provider_error');
    bare.message = '';
    expect(toAiError(bare).message).to.equal(`${unknown} (Details: provider_error)`);
  });

  it("says what Gezel's named engine failures mean, and keeps a crash connected", () => {
    const memory = toAiError(sdk('capacity_denied', 500));
    expect(memory.code).to.equal('model-unavailable');
    expect(memory.message).to.contain('enough free memory');
    expect(memory.detail).to.equal('provider: capacity_denied');

    // Mid-stream, so no status. Not provider-unavailable, which reconnects.
    const crash = toAiError(sdk('engine_crashed'));
    expect(crash.code).to.equal('unknown');
    expect(crash.message).to.equal('The AI model stopped unexpectedly. Try again.');

    expect(codeOf(sdk('engine_busy', 500))).to.equal('rate-limited');
    expect(codeOf(sdk('engine_launch_failed'))).to.equal('runtime-missing');
    expect(codeOf(sdk('context_length_exceeded', 400))).to.equal('budget-exceeded');
    expect(codeOf(sdk('engine_not_ready', 500))).to.equal('model-unavailable');
  });

  it('bounds and cleans text so the error always crosses the wire', () => {
    const error = aiError('unknown', 'a\0b', 'd'.repeat(5_000));
    expect(error.message).to.equal('ab');
    expect(error.detail).to.have.length(2_000);
  });
});
