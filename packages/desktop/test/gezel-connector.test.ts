/**
 * The real Gezel app SDK against a fake daemon.
 *
 * These pin the SDK behaviour DocBlocks' safety rests on — above all that a
 * silent reconnect can never register a new grant, which is what would raise
 * a consent prompt in Gezel with no user gesture behind it. An SDK upgrade
 * that changed that ordering must fail here, not in someone's Gezel window.
 */

import { expect } from 'chai';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HostServiceModule } from '@bendyline/gezel-app-sdk/host';

import type { AiChatEvent, AiChatKnowledge, AiChatProgress } from '@bendyline/docblocks/host';
import type { AiChatRequest } from '@bendyline/gezel-app-kit';

import { toAiError } from '../main/ai/ai-errors.js';
import { createDocBlocksAiHost } from '../main/ai/ai-host.js';
import {
  adaptImages,
  GezelConnector,
  HOSTED_KNOWLEDGE_UNAVAILABLE,
  knowledgeRuntimeInstalled,
  type AiCredentialStore,
  type GezelAiConnection,
  type GezelConnectorOptions,
} from '../main/ai/gezel-connector.js';
import { DAMAGED_NATIVE_REASON } from '../main/ai/gezel-native-host.js';
import { MAS_NATIVE_EXECUTABLES } from '../main/ai/gezel-mas-native.js';
import type { NativeFileManifest } from '../main/ai/gezel-staged-native.js';

const BASE_URL = 'https://127.0.0.1:59999';

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly bearer: string | null;
  readonly body: unknown;
}

class MemoryCredentials implements AiCredentialStore {
  deletes = 0;
  constructor(public token: string | null = null) {}
  async load(): Promise<string | null> {
    return this.token;
  }
  async save(token: string): Promise<void> {
    this.token = token;
  }
  async delete(): Promise<void> {
    this.token = null;
    this.deletes += 1;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sse(events: readonly unknown[]): Response {
  const text = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

class FakeDaemon {
  validToken: string | null = null;
  decision: 'approved' | 'denied' = 'approved';
  knowledgePassages: unknown[] = [];
  chatProgress: unknown[] = [];
  /** Refuse completions, as a model that cannot load would. */
  chatFailure: { status: number; code: string } | null = null;
  additionalModels: unknown[] = [];
  modelInstalled = false;
  readonly requests: RecordedRequest[] = [];

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    const authorization = new Headers(init?.headers).get('authorization');
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
    this.requests.push({ method, path: url.pathname, bearer, body });

    // The SDK refuses a service that does not advertise its API generation.
    if (method === 'GET' && url.pathname === '/api/health') {
      return json(200, { apiCompat: { floor: 1, current: 1 } });
    }
    if (method === 'POST' && url.pathname === '/v1/apps/register') {
      return json(200, {
        status: 'pending',
        grantRequestId: 'grant-1',
        verificationRequired: true,
        verificationCode: 'K7Q2XD',
      });
    }
    if (method === 'GET' && url.pathname === '/v1/apps/grant/grant-1') {
      if (this.decision === 'denied') return json(200, { status: 'denied' });
      this.validToken = 'issued-token';
      return json(200, { status: 'approved', token: 'issued-token' });
    }

    if (bearer === null || bearer !== this.validToken) {
      return json(401, { error: { code: 'unauthorized', message: 'Unknown token' } });
    }
    if (method === 'GET' && url.pathname === '/v1/models') {
      return json(200, {
        object: 'list',
        data: [
          { id: 'gezel:writer', object: 'model', created: 1, owned_by: 'gezel', is_fallback: true },
          ...this.additionalModels,
          ...(this.modelInstalled
            ? [
                {
                  id: 'llama-cpp:small-writer',
                  object: 'model',
                  created: 1,
                  owned_by: 'llama-cpp',
                  availability: 'available',
                },
              ]
            : []),
        ],
      });
    }
    if (method === 'GET' && url.pathname === '/v1/knowledge/state') {
      return json(200, {
        catalogs: [],
        reranker: { ready: true, downloading: false, message: null },
      });
    }
    if (method === 'POST' && url.pathname === '/v1/knowledge/retrieve') {
      return json(200, { reranked: true, passages: this.knowledgePassages });
    }
    if (method === 'POST' && url.pathname === '/v1/models/ensure') {
      return json(202, {
        status: 'downloading',
        model_id: 'llama-cpp:small-writer',
        job_id: 'install-1',
      });
    }
    if (method === 'GET' && url.pathname === '/v1/models/ensure/install-1/events') {
      this.modelInstalled = true;
      return sse([
        {
          type: 'progress',
          jobId: 'install-1',
          modelId: 'llama-cpp:small-writer',
          bytesWritten: 25,
          totalBytes: 100,
        },
        {
          type: 'done',
          jobId: 'install-1',
          modelId: 'llama-cpp:small-writer',
        },
      ]);
    }
    if (method === 'POST' && url.pathname === '/v1/chat/completions') {
      if (this.chatFailure) {
        return json(this.chatFailure.status, {
          error: { code: this.chatFailure.code, message: 'The model could not be loaded.' },
        });
      }
      const chunk = (content: string | undefined, finish: string | null, usage?: unknown) => ({
        id: 'c1',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'gezel:writer',
        choices: [
          { index: 0, delta: content === undefined ? {} : { content }, finish_reason: finish },
        ],
        ...(usage ? { usage } : {}),
      });
      return sse([
        ...this.chatProgress.map((gezel_progress) => ({
          ...chunk(undefined, null),
          choices: [],
          gezel_progress,
        })),
        {
          ...chunk(undefined, null),
          choices: [
            { index: 0, delta: { reasoning_content: 'Private planning.' }, finish_reason: null },
          ],
        },
        chunk('Hel', null),
        chunk('lo', null),
        chunk(undefined, 'stop', { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 }),
      ]);
    }
    if (method === 'DELETE' && url.pathname === '/v1/apps/docblocks/token') {
      this.validToken = null;
      return new Response(null, { status: 204 });
    }
    return json(404, { error: { code: 'not_found', message: 'No route' } });
  };

  paths(): string[] {
    return this.requests.map((request) => `${request.method} ${request.path}`);
  }
}

function connectorFor(daemon: FakeDaemon, credentials: MemoryCredentials): GezelConnector {
  return new GezelConnector({ credentials, endpoint: { baseUrl: BASE_URL, fetch: daemon.fetch } });
}

interface ChatOutcome {
  readonly events: AiChatEvent[];
  readonly text: string;
  readonly knowledge: AiChatKnowledge | undefined;
  readonly progress: AiChatProgress[];
}

/**
 * One request through DocBlocks' AI host over `connection`, the way a
 * renderer's request runs: the kit's host builds the body with DocBlocks'
 * policy, adds catalog passages, and streams the SDK's reply.
 */
async function chatThrough(
  connection: GezelAiConnection,
  request: Omit<AiChatRequest, 'purpose'> & { readonly purpose?: string },
): Promise<ChatOutcome> {
  const models = connection.models;
  // Engines are not what these pin: preparing one on connect would wait on a download.
  const unprepared: GezelAiConnection = {
    ...connection,
    models: {
      list: (options) => models.list(options),
      prepare: async () => undefined,
      ...(models.inspect
        ? {
            inspect: (id: string, options?: { signal?: AbortSignal }) =>
              models.inspect!(id, options),
          }
        : {}),
    },
  };
  const host = createDocBlocksAiHost({
    connector: { connect: async () => unprepared },
    preferences: {
      read: async () => ({ enabled: true, model: null, reviewMode: 'explicit' }),
      write: async () => undefined,
    },
    deviceFit: async () => ({ kind: 'unknown' }) as never,
  });
  await host.start();
  for (let index = 0; index < 20 && (await host.status()).kind !== 'ready'; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const events: AiChatEvent[] = [];
  await host.chat({ purpose: 'chat', ...request }, (event) => events.push(event as AiChatEvent))
    .done;
  return {
    events,
    text: events.map((event) => (event.kind === 'delta' ? event.text : '')).join(''),
    knowledge: events.find((event) => event.kind === 'knowledge')?.knowledge,
    progress: events.flatMap((event) => (event.kind === 'progress' ? [event.progress] : [])),
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

describe('Gezel connector against the app SDK', () => {
  it('a silent reconnect without a stored grant never registers one', async () => {
    const daemon = new FakeDaemon();
    const error = await rejection(
      connectorFor(daemon, new MemoryCredentials()).connect({ interactive: false }),
    );
    expect(toAiError(error).code).to.equal('approval-required');
    expect(daemon.paths()).to.not.include('POST /v1/apps/register');
  });

  it('a silent reconnect with a stale grant neither registers nor revokes', async () => {
    const daemon = new FakeDaemon();
    const credentials = new MemoryCredentials('stale-token');
    const error = await rejection(
      connectorFor(daemon, credentials).connect({ interactive: false }),
    );
    expect(toAiError(error).code).to.equal('approval-required');
    expect(daemon.paths()).to.deep.equal(['GET /api/health', 'GET /v1/models']);
    expect(credentials.token).to.equal('stale-token');
  });

  it('a silent reconnect reuses a valid stored grant', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    expect(connection.mode).to.equal('installed');
    const [model] = await connection.models.list();
    expect(model).to.include({
      id: 'gezel:writer',
      availability: 'available',
      locality: 'unknown',
    });
    expect(daemon.paths()).to.not.include('POST /v1/apps/register');
  });

  it('an interactive connect asks for inference and catalog authority with a typed code', async () => {
    const daemon = new FakeDaemon();
    const credentials = new MemoryCredentials();
    const codes: string[] = [];
    const connection = await connectorFor(daemon, credentials).connect({
      interactive: true,
      onVerificationCode: (code) => codes.push(code),
    });

    expect(codes).to.deep.equal(['K7Q2XD']);
    const register = daemon.requests.find((request) => request.path === '/v1/apps/register');
    expect(register?.body).to.deep.equal({
      appId: 'docblocks',
      appName: 'DocBlocks',
      scopes: ['openai', 'knowledge'],
      requireVerificationCode: true,
    });
    expect(credentials.token).to.equal('issued-token');
    expect(await connection.models.list()).to.have.length(1);
  });

  it('a declined connection stores nothing', async () => {
    const daemon = new FakeDaemon();
    daemon.decision = 'denied';
    const credentials = new MemoryCredentials();
    const error = await rejection(
      connectorFor(daemon, credentials).connect({
        interactive: true,
        onVerificationCode: () => undefined,
      }),
    );
    expect(toAiError(error).code).to.equal('approval-denied');
    expect(credentials.token).to.equal(null);
  });

  it('adapts a streamed completion', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const outcome = await chatThrough(connection, {
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Hi' }],
      maxTokens: 64,
      temperature: 0.2,
    });

    expect(outcome.text).to.equal('Hello');
    expect(outcome.events.at(-1)).to.deep.equal({
      kind: 'done',
      completion: {
        text: 'Hello',
        finishReason: 'stop',
        model: 'gezel:writer',
        usage: { promptTokens: 9, completionTokens: 2 },
      },
    });
    const request = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
    expect(request?.body).to.deep.equal({
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
      stream_options: { include_usage: true, include_progress: true },
      reasoning_effort: 'none',
      temperature: 0.2,
      max_tokens: 64,
    });
  });

  it('forwards a response schema as strict OpenAI structured output', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const schema = { type: 'object', properties: { headline: { type: 'string' } } };
    await chatThrough(connection, {
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Hi' }],
      responseFormat: { type: 'json_schema', name: 'slide', schema },
    });
    const request = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
    expect(request?.body).to.have.deep.property('response_format', {
      type: 'json_schema',
      json_schema: { name: 'slide', schema, strict: true },
    });
  });

  for (const purpose of ['write', 'chat', 'review', 'illustrate', 'study'] as const) {
    it(`uses the expected reasoning policy for ${purpose} through the real SDK`, async () => {
      const daemon = new FakeDaemon();
      daemon.validToken = 'kept-token';
      const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
        interactive: false,
      });
      const outcome = await chatThrough(connection, {
        model: 'gezel:writer',
        messages: [{ role: 'user', content: 'Rewrite this.' }],
        purpose,
        maxTokens: 8192,
        temperature: 0.35,
      });
      expect(outcome.text).to.equal('Hello');
      const request = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
      expect(request?.body).to.deep.equal({
        model: 'gezel:writer',
        messages: [{ role: 'user', content: 'Rewrite this.' }],
        stream: true,
        stream_options: { include_usage: true, include_progress: true },
        ...(purpose === 'write' ? {} : { reasoning_effort: 'none' }),
        temperature: 0.35,
        max_tokens: 8192,
      });
    });
  }

  it('lets a review on a local engine keep its thinking through the real SDK', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    await chatThrough(connection, {
      model: 'llama-cpp:reviewer',
      messages: [{ role: 'user', content: 'Review this.' }],
      purpose: 'review',
      maxTokens: 8192,
    });
    const request = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
    expect(request?.body).to.not.have.property('reasoning_effort');
    expect(request?.body).to.have.property('max_tokens', 8192);
  });

  for (const model of ['mlx:writer', 'llama-cpp:writer', 'ollama:writer', 'ds4:writer']) {
    it(`uses model capacity instead of a fixed writing cap for ${model}`, async () => {
      const daemon = new FakeDaemon();
      daemon.validToken = 'kept-token';
      daemon.additionalModels = [
        {
          id: model,
          object: 'model',
          created: 0,
          owned_by: model.split(':')[0],
          availability: 'available',
          context_window: 262_144,
        },
      ];
      const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
        interactive: false,
      });
      await chatThrough(connection, {
        model,
        purpose: 'write',
        messages: [{ role: 'user', content: 'Rewrite the complete document.' }],
      });
      const request = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
      expect(request?.body).to.have.property('max_tokens', 262_144);
    });
  }

  it('leaves unknown and remote output capacity to the provider without a fixed app cap', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    // The local model is unlisted, so its window is unknown; the remote one is
    // listed with a window, which a remote provider manages itself.
    daemon.additionalModels = [
      {
        id: 'openai:writer',
        object: 'model',
        created: 0,
        owned_by: 'openai',
        availability: 'available',
        context_window: 262_144,
      },
    ];
    for (const model of ['mlx:writer', 'openai:writer']) {
      await chatThrough(connection, {
        model,
        purpose: 'write',
        messages: [{ role: 'user', content: 'Write.' }],
      });
    }
    for (const request of daemon.requests.filter(
      (entry) => entry.path === '/v1/chat/completions',
    )) {
      expect(request.body).not.to.have.property('max_tokens');
    }
  });

  it('receives validated progress through the installed SDK without changing completion text', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const progress = { phase: 'prefill', percent: 42, outputTokens: null, tokensPerSecond: null };
    daemon.chatProgress = [
      progress,
      { ...progress, percent: 101 },
      { ...progress, detail: 'private' },
    ];
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const outcome = await chatThrough(connection, {
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Hi' }],
      purpose: 'write',
    });
    expect(outcome.progress).to.deep.equal([progress]);
    expect(outcome.text).to.equal('Hello');
    expect(outcome.events.at(-1)).to.have.nested.property('completion.finishReason', 'stop');
  });

  it('sends retrieved, cited knowledge through the real SDK completion request', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const source = 'knowledge://publisher/science/article';
    daemon.knowledgePassages = [
      {
        uri: source,
        title: 'Science',
        text: 'A relevant fact.',
        catalogId: 'science',
        version: '1',
      },
    ];
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const outcome = await chatThrough(connection, {
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Explain science.' }],
    });
    // What was cited reaches the renderer before any text.
    expect(outcome.events[0]).to.deep.equal({
      kind: 'knowledge',
      knowledge: {
        outcome: 'used',
        sources: [{ catalogId: 'science', name: 'science', titles: ['Science'] }],
        evidence: [
          {
            title: 'Science',
            catalogId: 'science',
            text: 'A relevant fact.',
            uri: 'knowledge://publisher/science/article',
          },
        ],
      },
    });
    expect(outcome.events.at(-1)).to.have.nested.property('completion.model', 'gezel:writer');
    const retrieval = daemon.requests.find((entry) => entry.path === '/v1/knowledge/retrieve');
    // The SDK picks the ranking mode; DocBlocks only asks.
    expect(retrieval?.body).to.include({ query: 'Explain science.' });
    const completion = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
    const body = completion?.body as {
      messages: Array<{ role: string; content: string }>;
      reasoning_effort?: string;
    };
    // No DocBlocks surface shows reasoning, so thinking is turned off.
    expect(body.reasoning_effort).to.equal('none');
    expect(body.messages[0].role).to.equal('system');
    expect(body.messages[0].content).to.contain(source).and.contain('A relevant fact.');
    expect(body.messages[1]).to.deep.equal({ role: 'user', content: 'Explain science.' });
  });

  // A turn with tools names no knowledge query, so Ask searches the catalogs
  // first; a Spokane note came out of general knowledge with the Pacific
  // Northwest catalog installed and enabled.
  it('finds catalog passages for a turn through the same SDK retrieval, without a completion', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    daemon.knowledgePassages = [
      {
        uri: 'knowledge://wiki/pnw/spokane',
        title: 'Spokane',
        text: 'Spokane is the largest city in eastern Washington.',
        catalogId: 'pnw',
        version: '1',
      },
    ];
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const host = createDocBlocksAiHost({
      connector: { connect: async () => connection },
      preferences: {
        read: async () => ({ enabled: true, model: null, reviewMode: 'explicit' }),
        write: async () => undefined,
      },
      deviceFit: async () => ({ kind: 'unknown' }) as never,
    });
    await host.start();
    for (let index = 0; index < 20 && (await host.status()).kind !== 'ready'; index += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const found = await host.knowledge?.find?.('Can you create a document about Spokane?');
    expect(found).to.have.property('ok', true);
    expect(found?.ok && found.value).to.deep.equal({
      outcome: 'used',
      sources: [{ catalogId: 'pnw', name: 'pnw', titles: ['Spokane'] }],
      evidence: [
        {
          title: 'Spokane',
          catalogId: 'pnw',
          text: 'Spokane is the largest city in eastern Washington.',
          uri: 'knowledge://wiki/pnw/spokane',
        },
      ],
    });
    const retrieval = daemon.requests.find((entry) => entry.path === '/v1/knowledge/retrieve');
    expect(retrieval?.body).to.include({ query: 'Can you create a document about Spokane?' });
    expect(daemon.requests.some((entry) => entry.path === '/v1/chat/completions')).to.equal(false);
  });

  it('searches no catalog for a request that opts out of knowledge', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    daemon.knowledgePassages = [
      {
        uri: 'knowledge://publisher/law/case',
        title: 'Sourdough Freight Lines v. Teamsters',
        text: 'A ruling.',
        catalogId: 'law',
        version: '1',
      },
    ];
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const outcome = await chatThrough(connection, {
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Tidy this sourdough transcript.' }],
      searchKnowledge: false,
    });
    expect(outcome.knowledge).to.equal(undefined);
    expect(daemon.requests.some((entry) => entry.path === '/v1/knowledge/retrieve')).to.equal(
      false,
    );
    const completion = daemon.requests.find((entry) => entry.path === '/v1/chat/completions');
    expect((completion?.body as { messages: unknown[] }).messages).to.deep.equal([
      { role: 'user', content: 'Tidy this sourdough transcript.' },
    ]);
  });

  it('reports cited knowledge before the model answers, even when it then fails', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    daemon.knowledgePassages = [
      {
        uri: 'knowledge://a/pnw/x',
        title: 'Panama Hotel',
        text: 'Fact.',
        catalogId: 'pnw',
        version: '1',
      },
    ];
    daemon.chatFailure = { status: 503, code: 'model_load_failed' };
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    // Loading a large model can take minutes; the report must not wait for it.
    const outcome = await chatThrough(connection, {
      model: 'gezel:writer',
      messages: [{ role: 'user', content: 'Panama Hotel' }],
    });
    expect(outcome.events[0]?.kind).to.equal('knowledge');
    expect(outcome.knowledge).to.deep.equal({
      outcome: 'used',
      sources: [{ catalogId: 'pnw', name: 'pnw', titles: ['Panama Hotel'] }],
      evidence: [
        { title: 'Panama Hotel', catalogId: 'pnw', text: 'Fact.', uri: 'knowledge://a/pnw/x' },
      ],
    });
    expect(outcome.events.at(-1)?.kind).to.equal('error');
  });

  it('downloads a model only when the caller explicitly requests it', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await connectorFor(daemon, new MemoryCredentials('kept-token')).connect({
      interactive: false,
    });
    const host = createDocBlocksAiHost({
      connector: { connect: async () => connection },
      preferences: {
        read: async () => ({ enabled: true, model: null, reviewMode: 'explicit' }),
        write: async () => undefined,
      },
      deviceFit: async () => ({ kind: 'unknown' }) as never,
    });
    await host.start();
    for (let index = 0; index < 20 && (await host.status()).kind !== 'ready'; index += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const progress: unknown[] = [];
    const installed = await host.installModel('llama-cpp:small-writer', (event) =>
      progress.push(event),
    ).done;
    expect(installed).to.have.property('ok', true);
    expect(daemon.paths()).to.include.members([
      'POST /v1/models/ensure',
      'GET /v1/models/ensure/install-1/events',
    ]);
    expect(progress).to.deep.equal([
      { phase: 'downloading', message: 'Downloading model', percent: 25 },
      { phase: 'ready', message: 'Model is ready.', percent: 100 },
    ]);
  });

  it('revoke withdraws the grant and forgets it locally', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const credentials = new MemoryCredentials('kept-token');
    const connection = await connectorFor(daemon, credentials).connect({ interactive: false });
    await connection.revoke?.();
    expect(daemon.paths()).to.include('DELETE /v1/apps/docblocks/token');
    expect(credentials.token).to.equal(null);
  });

  it('reports a missing SDK as a missing runtime', async () => {
    const connector = new GezelConnector({
      credentials: new MemoryCredentials(),
      loadSdk: () =>
        Promise.reject(
          Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' }),
        ),
    });
    const error = await rejection(connector.detect());
    expect(toAiError(error).code).to.equal('runtime-missing');
  });
});

describe('Gezel connector with the real embedding SDK', () => {
  let root: string;
  const cleanup: Array<() => Promise<void>> = [];
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'docblocks-embedding-'));
  });
  afterEach(async () => {
    try {
      for (const close of cleanup.splice(0)) await close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // A one-engine payload for whatever platform runs the tests, plus UV.
  const platformKey = `${process.platform}-${process.arch}`;
  const engine = { sha256: '0'.repeat(64), sizeBytes: 6, signature: 'hash-only' as const };
  const PINS: NativeFileManifest = {
    schemaVersion: 2,
    release: '0.1.63',
    platforms: {
      [platformKey]: { files: { engine, uv: { ...engine, sizeBytes: 2 } }, symlinks: {} },
    },
  };
  async function stagePayload(
    files: readonly string[] = [`${platformKey}/engine`],
    release = PINS.release,
  ) {
    const dir = path.join(root, 'native');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'release.json'), JSON.stringify({ release }));
    for (const file of files) {
      await mkdir(path.join(dir, path.dirname(file)), { recursive: true });
      await writeFile(path.join(dir, file), 'engine');
    }
    return dir;
  }

  function hosted(options: Partial<GezelConnectorOptions> = {}) {
    const daemon = new FakeDaemon();
    daemon.validToken = 'private-token';
    const starts: unknown[] = [];
    const verifications: unknown[] = [];
    let stops = 0;
    const service: HostServiceModule = {
      async startService(input) {
        starts.push(input);
        return {
          port: 49998,
          clientToken: 'private-token',
          cert: null,
          profile: 'embedded-inference',
          fetch: daemon.fetch,
          stop: async () => {
            stops++;
          },
        };
      },
      async verifyNativeBinaries(input) {
        verifications.push(input);
        return { reused: true, reason: 'fixture', nativeBinDir: input.candidates[0] };
      },
    };
    const connector = new GezelConnector({
      credentials: new MemoryCredentials(),
      home: root,
      hostInProcess: true,
      loadService: async () => service,
      ...options,
    });
    async function connect() {
      const connection = await connector.connect({ interactive: false });
      cleanup.push(() => connection.close());
      return connection;
    }
    return { connector, connect, service, starts, verifications, daemon, stops: () => stops };
  }

  it('silently hosts an inference-only service with direct transport when Gezel is absent', async () => {
    const fixture = hosted();
    const connection = await fixture.connect();
    expect(connection.mode).to.equal('hosted');
    expect(fixture.starts).to.have.length(1);
    // Options the SDK adds later default to off, so pin what DocBlocks relies on.
    expect(fixture.starts[0]).to.deep.include({
      home: path.join(root, 'apps', 'docblocks'),
      role: 'user',
      embeddedInferenceOnly: true,
      // gezel-app-sdk keeps a hosted daemon's log lines off the app's stdout.
      logOutput: 'stderr',
      port: 0,
      preferCanonicalPort: false,
    });
    // DocBlocks never offers command-line models (Codex and the like) as AI.
    expect(fixture.starts[0]).not.to.have.property('commandLines', true);
    expect(fixture.daemon.paths()).not.to.include('POST /v1/apps/register');
    await connection.close();
    await connection.close();
    expect(fixture.stops()).to.equal(1);
  });

  it('keeps packaged hosting inside its home and lets the SDK scrub and restore engine overrides', async () => {
    const keys = ['GEZEL_READONLY_MODEL_HOMES', 'GEZEL_LLAMA_SERVER_BIN', 'GGML_BACKEND_PATH'];
    const previous = new Map(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) process.env[key] = '/outside/sandbox';
    try {
      const fixture = hosted({
        standalone: false,
        hostHome: path.join(root, 'private'),
        hostNative: {
          nativeBinDir: await stagePayload(),
          distributionProfile: 'store',
          canHost: true,
          stagedWithoutUv: true,
        },
        loadNativeManifest: async () => PINS,
      });
      expect(await fixture.connector.detect()).to.deep.equal({
        installed: false,
        running: false,
        version: null,
        canHost: true,
      });
      const connection = await fixture.connect();
      for (const key of keys) expect(process.env[key], key).to.equal(undefined);
      // DocBlocks checks its own payload; Gezel's hash and signature verifier never runs.
      expect(fixture.verifications).to.deep.equal([]);
      expect(fixture.starts[0]).to.include({ home: path.join(root, 'private') });
      await connection.close();
      for (const key of keys) expect(process.env[key], key).to.equal('/outside/sandbox');
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('refuses engines from another release in plain words, before starting the service', async () => {
    const fixture = hosted({
      hostNative: {
        nativeBinDir: await stagePayload(undefined, '0.1.62'),
        distributionProfile: 'store',
        canHost: true,
        stagedWithoutUv: true,
        damagedPayloadReason: DAMAGED_NATIVE_REASON,
      },
      loadNativeManifest: async () => PINS,
    });
    const error = toAiError(await rejection(fixture.connect()));
    expect(error).to.deep.equal({
      code: 'runtime-missing',
      message: DAMAGED_NATIVE_REASON,
      detail: 'engines are release 0.1.62; this build needs 0.1.63',
    });
    expect(fixture.starts).to.deep.equal([]);
  });

  it('expects UV only in a payload DocBlocks did not stage itself', async () => {
    const reason = 'The engines in DOCBLOCKS_GEZEL_NATIVE_BIN_DIR do not match.';
    const staged = (stagedWithoutUv: boolean) =>
      hosted({
        hostNative: {
          nativeBinDir: path.join(root, 'native'),
          distributionProfile: 'store',
          canHost: true,
          damagedPayloadReason: reason,
          ...(stagedWithoutUv ? { stagedWithoutUv } : {}),
        },
        loadNativeManifest: async () => PINS,
      });
    await stagePayload();
    const connection = await staged(true).connect();
    await connection.close();
    const error = toAiError(await rejection(staged(false).connect()));
    expect(error).to.include({ message: reason, detail: `missing: ${platformKey}/uv` });
  });

  it('checks a Mac App Store payload for its executables only, since Apple re-signs them', async () => {
    const fixture = hosted({
      hostNative: {
        nativeBinDir: await stagePayload(MAS_NATIVE_EXECUTABLES),
        distributionProfile: 'store',
        canHost: true,
        macAppStore: true,
      },
      // Pinned sizes that no file here matches: a store payload ignores them.
      loadNativeManifest: async () => PINS,
    });
    const connection = await fixture.connect();
    await connection.close();
    await rm(path.join(root, 'native', MAS_NATIVE_EXECUTABLES[0]));
    const error = toAiError(await rejection(fixture.connect()));
    expect(error).to.include({
      code: 'runtime-missing',
      message: DAMAGED_NATIVE_REASON,
      detail: `missing: ${MAS_NATIVE_EXECUTABLES[0]}`,
    });
    expect(fixture.verifications).to.deep.equal([]);
  });

  it('never loads or starts the bundled service below its OS floor', async () => {
    const reason = 'Built-in AI and dictation need macOS 13.3 or later.';
    const stopped = new Error('Stopped after inspecting the SDK connection options');
    let reachedSdk = false;
    const fixture = hosted({
      standalone: false,
      hostNative: {
        distributionProfile: 'store',
        canHost: false,
        unavailableReason: reason,
      },
      loadService: async () => {
        throw new Error('must not load the service');
      },
      loadHostSdk: async () =>
        ({
          connectDesktopEmbedding: async (options: unknown) => {
            reachedSdk = true;
            expect(options).not.to.have.property('host');
            throw stopped;
          },
        }) as unknown as typeof import('@bendyline/gezel-app-sdk/host'),
    });
    expect(await fixture.connector.detect()).to.deep.include({
      canHost: false,
      hostUnavailableReason: reason,
    });
    expect(await rejection(fixture.connect())).to.equal(stopped);
    expect(reachedSdk).to.equal(true);
    expect(fixture.starts).to.deep.equal([]);
    expect(fixture.verifications).to.deep.equal([]);
  });

  it('asks the SDK for image generation in every desktop build, and adapts it', async () => {
    const asked: unknown[] = [];
    const generated: unknown[] = [];
    const images = {
      access: async () => 'granted' as const,
      requestAccess: async () => undefined,
      models: async () => [],
      ensure: async () => ({ status: 'ready' as const, modelId: 'sd-cpp:x' }),
      ensureEvents: async function* () {},
      cancelEnsure: async () => undefined,
      remove: async () => undefined,
      styles: async () => [{ id: 'watercolor', base_models: ['sd-cpp:x'] }],
      ensureStyle: async (id: string) => ({ status: 'downloading' as const, jobId: `job-${id}` }),
      styleEnsureEvents: async function* () {},
      cancelStyleEnsure: async () => undefined,
      removeStyle: async () => undefined,
      generate: async (
        input: unknown,
        options: { onProgress?: (progress: Record<string, unknown>) => void },
      ) => {
        generated.push(input);
        options.onProgress?.({ phase: 'sampling', step: 1, totalSteps: 4 });
        return {
          png: new Uint8Array(8),
          width: 1,
          height: 1,
          seed: 1,
          model: 'sd-cpp:x',
          steps: 4,
          durationMs: 1,
        };
      },
    };
    const connectorFor = (macAppStore: boolean) =>
      new GezelConnector({
        credentials: new MemoryCredentials(),
        knowledgeRuntime: () => true,
        ...(macAppStore
          ? {
              hostNative: {
                distributionProfile: 'store' as const,
                canHost: false,
                macAppStore: true,
              },
            }
          : {}),
        loadHostSdk: async () =>
          ({
            connectDesktopEmbedding: async (options: { images?: boolean }) => {
              asked.push(options.images);
              return {
                mode: 'hosted',
                app: {},
                models: { list: async () => [] },
                revoke: async () => undefined,
                close: async () => undefined,
                ...(options.images ? { images } : {}),
              };
            },
          }) as unknown as typeof import('@bendyline/gezel-app-sdk/host'),
      });
    const connected = await connectorFor(false).connect({ interactive: false });
    const desktop = { images: connected.images ? adaptImages(connected.images) : undefined };
    const store = await connectorFor(true).connect({ interactive: false });
    // The Mac App Store build bundles sd.cpp too.
    expect(asked).to.deep.equal([true, true]);
    expect(store.images).not.to.equal(undefined);
    const signal = new AbortController().signal;
    expect(await desktop.images!.styles!.models(signal)).to.deep.equal([
      { id: 'watercolor', base_models: ['sd-cpp:x'] },
    ]);
    expect(await desktop.images!.styles!.ensure('watercolor', signal)).to.deep.equal({
      status: 'downloading',
      jobId: 'job-watercolor',
    });
    const progress: unknown[] = [];
    await desktop.images!.generate(
      { prompt: 'A lighthouse', aspectRatio: '16:9', seed: 3, style: 'watercolor' },
      { signal, onProgress: (p) => progress.push(p) },
    );
    expect(generated).to.deep.equal([
      { prompt: 'A lighthouse', aspectRatio: '16:9', seed: 3, style: 'watercolor' },
    ]);
    expect(progress).to.deep.equal([{ phase: 'sampling', step: 1, totalSteps: 4 }]);
  });

  it('does not verify or load bundled engines when a stored standalone grant works', async () => {
    const daemon = new FakeDaemon();
    daemon.validToken = 'kept-token';
    const connection = await new GezelConnector({
      credentials: new MemoryCredentials('kept-token'),
      endpoint: { baseUrl: BASE_URL, fetch: daemon.fetch },
      hostInProcess: true,
      hostNative: {
        nativeBinDir: '/unused',
        distributionProfile: 'store',
        canHost: true,
      },
      loadService: async () => {
        throw new Error('must not load hosted service');
      },
    }).connect({ interactive: false });
    cleanup.push(() => connection.close());
    expect(connection.mode).to.equal('installed');
  });

  it('uses SDK inventory for system model readiness and filters unsupported hosted engines', async () => {
    const fixture = hosted();
    fixture.daemon.additionalModels = [
      {
        id: 'apple-foundation-models:apple-foundation-models',
        object: 'model',
        created: 0,
        owned_by: 'apple-foundation-models',
        availability: 'unavailable',
        unavailable_reason: 'Enable Apple Intelligence.',
        locality: 'on-device',
        preparation: 'system-settings',
      },
      {
        id: 'llama-cpp:writer',
        object: 'model',
        created: 0,
        owned_by: 'llama-cpp',
        availability: 'available',
        locality: 'on-device',
      },
      {
        id: 'copilot:writer',
        object: 'model',
        created: 0,
        owned_by: 'copilot',
        availability: 'available',
        locality: 'network',
      },
    ];
    const connection = await fixture.connect();
    expect((await connection.models.list()).map((entry) => entry.id)).to.deep.equal([
      'apple-foundation-models:apple-foundation-models',
      'llama-cpp:writer',
    ]);
    const outcome = await chatThrough(connection, {
      model: 'apple-foundation-models:apple-foundation-models',
      messages: [{ role: 'user', content: 'Hello' }],
    });
    expect(outcome.events.at(-1)).to.deep.equal({
      kind: 'error',
      error: { code: 'model-unavailable', message: 'Enable Apple Intelligence.' },
    });
    expect(fixture.daemon.paths()).not.to.include('POST /v1/chat/completions');
  });

  describe('knowledge catalogs in the hosted service', () => {
    const writer = {
      id: 'llama-cpp:writer',
      object: 'model',
      created: 0,
      owned_by: 'llama-cpp',
      availability: 'available',
      locality: 'on-device',
    };

    it('withholds catalogs and retrieval without the embedding runtime', async () => {
      const fixture = hosted({ knowledgeRuntime: () => false });
      fixture.daemon.additionalModels = [writer];
      fixture.daemon.knowledgePassages = [
        { uri: 'knowledge://a/b/c', title: 'C', text: 'Fact.', catalogId: 'b', version: '1' },
      ];
      const connection = await fixture.connect();
      expect(connection.knowledge).to.equal(undefined);
      expect(connection.knowledgeUnavailable).to.equal(HOSTED_KNOWLEDGE_UNAVAILABLE);

      await chatThrough(connection, {
        model: 'llama-cpp:writer',
        messages: [{ role: 'user', content: 'Explain.' }],
      });
      expect(fixture.daemon.paths()).not.to.include('POST /v1/knowledge/retrieve');
      const completion = fixture.daemon.requests.find(
        (entry) => entry.path === '/v1/chat/completions',
      );
      expect((completion?.body as { messages: unknown[] }).messages).to.deep.equal([
        { role: 'user', content: 'Explain.' },
      ]);
    });

    it('offers catalogs once the hosted service can embed queries', async () => {
      const connection = await hosted({ knowledgeRuntime: () => true }).connect();
      expect(connection.knowledge?.state).to.be.a('function');
      expect(connection.knowledgeUnavailable).to.equal(undefined);
    });

    it('leaves a connected Gezel app its own catalogs', async () => {
      const daemon = new FakeDaemon();
      daemon.validToken = 'kept-token';
      const connection = await new GezelConnector({
        credentials: new MemoryCredentials('kept-token'),
        endpoint: { baseUrl: BASE_URL, fetch: daemon.fetch },
        knowledgeRuntime: () => false,
      }).connect({ interactive: false });
      cleanup.push(() => connection.close());
      expect(connection.mode).to.equal('installed');
      expect(connection.knowledge?.state).to.be.a('function');
    });

    it('detects the embedding runtime by resolving it', () => {
      const failing = (code: string) => () => {
        throw Object.assign(new Error(code), { code });
      };
      expect(knowledgeRuntimeInstalled(() => '/node_modules/@huggingface/transformers')).to.equal(
        true,
      );
      expect(knowledgeRuntimeInstalled(failing('ERR_PACKAGE_PATH_NOT_EXPORTED'))).to.equal(true);
      expect(knowledgeRuntimeInstalled(failing('MODULE_NOT_FOUND'))).to.equal(false);
    });
  });

  it('requires the embedding SDK instead of quietly running the legacy integration', async () => {
    const connector = new GezelConnector({
      credentials: new MemoryCredentials(),
      loadHostSdk: async () => ({}) as typeof import('@bendyline/gezel-app-sdk/host'),
    });
    expect(toAiError(await rejection(connector.connect({ interactive: false }))).code).to.equal(
      'runtime-missing',
    );
  });
});
