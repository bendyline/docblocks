/**
 * A stand-in for the person's installed Gezel, speaking only the parts of the
 * local app protocol DocBlocks uses: health, app registration with a typed
 * verification code, grant polling, model listing, and streamed chat.
 *
 * Discovery reads `<GEZEL_HOME>/runtime/port` and uses plain HTTP when there
 * is no `cert.pem`, so no TLS is involved. Chat answers are scripted from the
 * request itself so the editor flows are deterministic; pass `upstream` to
 * forward chat to a real OpenAI-compatible server instead.
 */

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { AiChatProgress } from '@bendyline/docblocks/host';
import { GEZEL_API_GENERATION, GEZEL_API_GENERATION_FLOOR } from '@bendyline/gezel';

export const FAKE_GEZEL_TOKEN = 'fake-gezel-token';
export const FAKE_GEZEL_CODE = '428-913';
export const FAKE_GEZEL_MODEL = 'mlx:fake-writer-q4';
export const FAKE_COMPOSE_TEXT = 'This closing paragraph was drafted by the fake Gezel.';
export const FAKE_REWRITE_TEXT = 'The fake Gezel rewrote this sentence.';
export const FAKE_REVIEW_SUFFIX = ' (reviewed)';
export const FAKE_SUMMARY_OVERVIEW = 'The fake Gezel summarized this document.';
export const FAKE_IMAGE_MODEL = 'sd-cpp:fake-painter';
/** A real 1x1 PNG, so the host's signature check and the media folder see an image. */
const FAKE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

interface ChatMessage {
  readonly role: string;
  readonly content: string;
}

export interface RecordedChat {
  readonly authorization: string | undefined;
  readonly model: unknown;
  readonly stream: unknown;
  readonly maxTokens: unknown;
  readonly streamOptions: unknown;
  readonly messages: readonly ChatMessage[];
  /** The reply format asked for (its JSON schema's name), when one was. */
  readonly responseFormat?: string;
}

/** One step of a scripted tool turn: the tool the fake model calls, and with what. */
export interface FakeTurnStep {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export interface RecordedTurn {
  readonly authorization: string | undefined;
  /** The `/v1/turns` request body. */
  readonly request: Record<string, unknown>;
  /** What the app answered each tool call with, in order. */
  readonly results: Array<{ readonly name: string; readonly content: string; isError: boolean }>;
  /** `stop`, or `cancelled` when the app stopped the turn. */
  finishReason: string | null;
}

export interface FakeGezel {
  readonly home: string;
  readonly chats: readonly RecordedChat[];
  /** Tool turns (`/v1/turns`), in order. */
  readonly turns: readonly RecordedTurn[];
  readonly registrations: number;
  /** Bodies of `/v1/knowledge/retrieve` requests, in order. */
  readonly retrievals: readonly Record<string, unknown>[];
  /** Chat streams the client closed before the last chunk. */
  readonly abandonedStreams: number;
  /** Bodies of `/v1/images/generations` requests, with their bearer token. */
  readonly images: readonly Record<string, unknown>[];
  /** Approve the pending connection, as a person typing the code would. */
  approve(): void;
  close(): Promise<void>;
}

export interface FakeGezelOptions {
  readonly home: string;
  /** Forward chat to this OpenAI-compatible base URL instead of scripting it. */
  readonly upstream?: { readonly baseUrl: string; readonly model: string };
  /** Pause between scripted chunks, so a test can stop a stream midway. */
  readonly chunkDelayMs?: number;
  /** The model's reported context window; 4,096 matches Apple's on-device model. */
  readonly contextWindow?: number;
  /** Request-local engine metadata before visible reply text. */
  readonly chatProgress?: readonly AiChatProgress[];
  /** Replies for exercising truncation and continuation across requests. */
  readonly replies?: readonly { text: string; finishReason: 'stop' | 'length' }[];
  /** Serve `/v1/images` with one installed model, as a Gezel that allowed images. */
  readonly images?: boolean;
  /** One installed, enabled catalog, and the passages every retrieval returns. */
  readonly knowledge?: {
    readonly catalog: { readonly id: string; readonly name: string };
    readonly passages: readonly { readonly title: string; readonly text: string }[];
  };
  /**
   * Serve tool turns (`/v1/turns`) and list the model as able to run them.
   * Each turn calls `steps` in order, waiting for the app's result to each,
   * then says `reply`. `stepDelayMs` holds the turn before each call, so a
   * test can stop it midway.
   */
  readonly turns?: {
    readonly steps: readonly FakeTurnStep[];
    readonly reply: string;
    readonly stepDelayMs?: number;
  };
}

async function readJson(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function sendJson(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function documentFrom(messages: readonly ChatMessage[]): string {
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  const match = /<document>\n([\s\S]*?)\n<\/document>/u.exec(user);
  return match?.[1] ?? '';
}

/** One finding on the first plain prose line that occurs exactly once. */
function scriptedReview(source: string): string {
  const line = source
    .split('\n')
    .map((candidate) => candidate.trim())
    .find(
      (candidate) =>
        candidate.length > 24 &&
        /^[A-Za-z]/u.test(candidate) &&
        source.indexOf(candidate) === source.lastIndexOf(candidate),
    );
  if (!line) return '[]';
  return JSON.stringify([
    {
      quote: line,
      replacement: `${line}${FAKE_REVIEW_SUFFIX}`,
      category: 'Clarity',
      severity: 'suggestion',
      message: 'Mark this sentence as reviewed.',
      rationale: 'A deterministic finding from the fake Gezel.',
    },
    {
      quote: line,
      replacement: null,
      category: 'Tone',
      severity: 'info',
      message: 'An informational note with nothing to apply.',
      rationale: null,
    },
  ]);
}

const YEAR = /\b(1\d{3}|2\d{3})\b/gu;
const FILLER = new Set(['the', 'a', 'an', 'and', 'in', 'its', 'of', 'to', 'then', 'was', 'it']);

/** Up to `count` words from `text` that are not filler, for grounded labels. */
function words(text: string, count: number, fromEnd = false): string {
  const kept = (text.match(/[A-Za-z][A-Za-z-]*/gu) ?? []).filter(
    (word) => !FILLER.has(word.toLowerCase()),
  );
  return (fromEnd ? kept.slice(-count) : kept.slice(0, count)).join(' ');
}

/**
 * The planner's picks: the first two passages offered, a timeline for one
 * with several years in it and a flowchart otherwise.
 */
function scriptedPlan(messages: readonly ChatMessage[]): string {
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  const passages = [...user.matchAll(/<passage id="(P\d+)"[^>]*>\n([\s\S]*?)\n<\/passage>/gu)];
  return JSON.stringify(
    passages.slice(0, 2).map(([, id, text]) => {
      const dated = (text?.match(YEAR) ?? []).length >= 2;
      return {
        passage: id,
        kind: dated ? 'timeline' : 'flow',
        title: dated ? 'Milestones' : 'How it works',
        show: dated ? 'The milestones by year.' : 'The steps in order.',
      };
    }),
  );
}

/** Auto's kind, chosen as the planner chooses: a timeline for several years, else a flowchart. */
function scriptedKind(messages: readonly ChatMessage[]): string {
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  const passage = /<passage>\n([\s\S]*?)\n<\/passage>/u.exec(user)?.[1] ?? '';
  return JSON.stringify({ kind: (passage.match(YEAR) ?? []).length >= 2 ? 'timeline' : 'flow' });
}

/** A diagram spec built only from the passage's own words, so it is grounded. */
function scriptedDiagram(messages: readonly ChatMessage[]): string {
  const system = messages.find((message) => message.role === 'system')?.content ?? '';
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  const passage = /<passage>\n([\s\S]*?)\n<\/passage>/u.exec(user)?.[1] ?? '';
  if (system.includes('into a timeline')) {
    const segments = passage.split(YEAR);
    const events: { when: string; label: string }[] = [];
    for (let index = 1; index < segments.length; index += 2) {
      events.push({
        when: segments[index] ?? '',
        label: words(segments[index - 1] ?? '', 3, true),
      });
    }
    return JSON.stringify({ events });
  }
  const sentences = passage.split(/(?<=[.!?])\s+/u).filter((sentence) => sentence.trim());
  const nodes = sentences.slice(0, 4).map((sentence, index) => ({
    id: `n${String(index + 1)}`,
    label: words(sentence, 3),
  }));
  const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index]?.id, to: node.id }));
  return JSON.stringify({ direction: 'LR', nodes, edges });
}

/** The sentences of a study-aid passage, without its section headings. */
function passageSentences(messages: readonly ChatMessage[]): string[] {
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  const passage = /<passage>\n([\s\S]*?)\n<\/passage>/u.exec(user)?.[1] ?? '';
  return passage
    .split('\n')
    .filter((line) => !line.startsWith('## '))
    .join(' ')
    .split(/(?<=[.!?])\s+/u)
    .filter((sentence) => sentence.trim().length > 20);
}

/**
 * Study cards for one section (Squisq's protocol, named by its reply
 * format), worded from the section's own sentences so they pass its checks:
 * an answer the section states, never a question about "the document".
 */
function scriptedStudyCards(messages: readonly ChatMessage[], kind: 'flashcard' | 'quiz'): string {
  const sentences = passageSentences(messages).slice(0, 2);
  return JSON.stringify({
    cards: sentences.map((sentence) =>
      kind === 'quiz'
        ? {
            question: `${words(sentence, 4)}: which is right?`,
            correct: words(sentence, 6),
            wrong: ['A printed manual', 'A video tutorial', 'A spreadsheet export'],
            why: sentence,
          }
        : { question: `${words(sentence, 4)}, how so?`, answer: sentence },
    ),
  });
}

/**
 * Analyze table and chart suggestions: the first chart on the menu, worded
 * by DocBlocks (an empty title and caption keep its own), and a finding
 * that quotes the first column summary's spread, so it passes the number check.
 */
function scriptedTableAnswer(messages: readonly ChatMessage[], format: string): string {
  const user = messages.find((message) => message.role === 'user')?.content ?? '';
  if (format === 'table_findings') {
    const line = /^(K\d+): ([^:\n]+): .*?spread ([^;\n]+)/mu.exec(user);
    return JSON.stringify({
      findings: line
        ? [
            {
              basis: [line[1]],
              text: `The ${line[2]!.trim()} column spreads ${line[3]!.trim()} across the rows.`,
            },
          ]
        : [],
    });
  }
  const first = /^(C\d+):/mu.exec(user)?.[1];
  return JSON.stringify({ charts: first ? [{ id: first, title: '', caption: '' }] : [] });
}

function scriptedAnswer(messages: readonly ChatMessage[], format?: string): string {
  if (format === 'chart_plan' || format === 'chart_request' || format === 'table_findings') {
    return scriptedTableAnswer(messages, format);
  }
  if (format === 'study_flashcards') return scriptedStudyCards(messages, 'flashcard');
  if (format === 'study_quiz') return scriptedStudyCards(messages, 'quiz');
  // Illustrate's second look at a drawn picture: rated well, so nothing is flagged.
  if (format === 'picture_rating') {
    return JSON.stringify({
      fits: true,
      central: true,
      faithful: true,
      reason: 'It shows the passage’s main point.',
      score: 80,
    });
  }
  const system = messages.find((message) => message.role === 'system')?.content ?? '';
  if (system.includes('You summarize documents')) {
    return `${FAKE_SUMMARY_OVERVIEW}\n\n- It compares wiki tools.\n- It favours plain Markdown files.`;
  }
  if (system.includes('You take notes') || system.includes('You condense notes')) {
    return '- A note from the fake Gezel.';
  }
  if (system.includes('You edit a narrated presentation')) {
    const input = JSON.parse(messages.at(-1)?.content ?? '{}') as {
      position: string;
      current: { layout: string; headline: string; points: string[] };
    };
    return JSON.stringify({
      ...input.current,
      headline:
        [
          'Your ideas deserve a voice',
          'Write. Present. Share.',
          'Your words, in sync',
          'One document. A complete story.',
        ][Number.parseInt(input.position, 10) - 1] ?? input.current.headline,
    });
  }
  if (system.includes('You plan illustrations')) return scriptedPlan(messages);
  if (system.includes('You choose the kind of diagram')) return scriptedKind(messages);
  if (system.includes('You turn one passage into')) return scriptedDiagram(messages);
  if (system.includes('document reviewer')) return scriptedReview(documentFrom(messages));
  if (system.includes('Rewrite only the supplied selection')) return FAKE_REWRITE_TEXT;
  return FAKE_COMPOSE_TEXT;
}

function chunk(content: string | null, finishReason: string | null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-fake',
    object: 'chat.completion.chunk',
    created: 0,
    model: FAKE_GEZEL_MODEL,
    choices: [
      { index: 0, delta: content === null ? {} : { content }, finish_reason: finishReason },
    ],
  })}\n\n`;
}

/** Stream `text` in small deltas; false when the client went away first. */
async function streamScripted(
  response: http.ServerResponse,
  text: string,
  delayMs: number,
  progress: readonly AiChatProgress[] = [],
  finishReason = 'stop',
): Promise<boolean> {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const gezel_progress of progress) {
    if (response.destroyed) return false;
    response.write(
      `data: ${JSON.stringify({ id: 'fake', object: 'chat.completion.chunk', created: 0, model: FAKE_GEZEL_MODEL, choices: [], gezel_progress })}\n\n`,
    );
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  // Several deltas, so the renderer's streaming path is exercised.
  const pieces = text.match(/[\s\S]{1,16}/gu) ?? [];
  for (const piece of pieces) {
    if (response.destroyed) return false;
    response.write(chunk(piece, null));
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  if (response.destroyed) return false;
  response.write(chunk(null, finishReason));
  response.end('data: [DONE]\n\n');
  return true;
}

async function streamUpstream(
  response: http.ServerResponse,
  body: Record<string, unknown>,
  upstream: NonNullable<FakeGezelOptions['upstream']>,
): Promise<void> {
  const forwarded = await fetch(`${upstream.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, model: upstream.model, stream: true }),
  });
  if (!forwarded.ok || !forwarded.body) {
    sendJson(response, 502, { error: { code: 'upstream_failed', message: forwarded.statusText } });
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for await (const piece of forwarded.body) response.write(piece);
  response.end();
}

/** A tool turn that is running: where its events go, and who waits on a tool result. */
interface LiveTurn {
  readonly record: RecordedTurn;
  cancelled: boolean;
  /** Wakes the turn: with the app's answer to the pending call, or null when it was stopped. */
  wake: ((result: Record<string, unknown> | null) => void) | null;
}

/**
 * Run one scripted tool turn over `response`, in Gezel's event grammar. The
 * engine's part (the model's rounds) is the script; the app's part (running
 * each tool) is real, and awaited exactly as Gezel awaits it.
 */
async function streamScriptedTurn(
  response: http.ServerResponse,
  turnId: string,
  live: LiveTurn,
  script: NonNullable<FakeGezelOptions['turns']>,
  contextWindow: number,
): Promise<void> {
  const body = live.record.request;
  const send = (event: Record<string, unknown>) => {
    if (!response.destroyed) response.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const input = [body.context, body.input].filter(Boolean).join('\n\n');
  const append: Array<Record<string, unknown>> = [{ role: 'user', content: input }];
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  send({
    type: 'turn.started',
    turnId,
    protocol: 1,
    model: body.model,
    contextWindow,
    maxOutputTokens: null,
    toolListing: 'full',
    history: { kept: messages.length, trimmed: 0, condensed: 0 },
  });
  for (const [index, step] of script.steps.entries()) {
    if (script.stepDelayMs) await new Promise((resolve) => setTimeout(resolve, script.stepDelayMs));
    if (live.cancelled) break;
    const callId = `call_${index + 1}`;
    append.push({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: callId, name: step.name, arguments: JSON.stringify(step.arguments) }],
    });
    const answered = new Promise<Record<string, unknown> | null>((resolve) => {
      live.wake = resolve;
    });
    send({
      type: 'tool.started',
      callId,
      name: step.name,
      arguments: step.arguments,
      ordinal: index + 1,
      budgetChars: 8_000,
      timeoutMs: 60_000,
    });
    const result = await answered;
    live.wake = null;
    const content =
      result === null
        ? 'ERROR: stopped'
        : result.ok === false
          ? `ERROR: ${String(result.error)}`
          : String(result.content ?? '');
    const isError = result === null || result.ok === false || result.isError === true;
    live.record.results.push({ name: step.name, content, isError });
    append.push({ role: 'tool', toolCallId: callId, content });
    send({
      type: 'tool.finished',
      callId,
      name: step.name,
      isError,
      durationMs: 1,
      resultChars: content.length,
      truncated: false,
    });
    if (result === null) break;
  }
  const text = live.cancelled ? '' : script.reply;
  if (text) {
    send({ type: 'delta', content: text });
    append.push({ role: 'assistant', content: text });
  }
  live.record.finishReason = live.cancelled ? 'cancelled' : 'stop';
  send({
    type: 'done',
    finishReason: live.record.finishReason,
    text,
    usage: null,
    transcript: { append, complete: !live.cancelled },
  });
  response.end();
}

export async function startFakeGezel(options: FakeGezelOptions): Promise<FakeGezel> {
  const chats: RecordedChat[] = [];
  const turns: RecordedTurn[] = [];
  const liveTurns = new Map<string, LiveTurn>();
  const retrievals: Record<string, unknown>[] = [];
  const images: Record<string, unknown>[] = [];
  const knowledge = options.knowledge;
  let registrations = 0;
  let abandonedStreams = 0;
  let approved = false;
  const waiters = new Set<() => void>();

  const authorized = (request: http.IncomingMessage) =>
    request.headers.authorization === `Bearer ${FAKE_GEZEL_TOKEN}`;

  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/api/health') {
        // The SDK treats a daemon without this handshake as too old to use and
        // hosts its own engine instead, so pairing would never start.
        sendJson(response, 200, {
          status: 'ok',
          version: '0.0.0-fake',
          apiCompat: { floor: GEZEL_API_GENERATION_FLOOR, current: GEZEL_API_GENERATION },
          ...(options.images ? { images: { available: true } } : {}),
          ...(options.turns ? { features: ['turns.v1'] } : {}),
        });
      } else if (
        options.images &&
        request.method === 'GET' &&
        url.pathname === '/v1/images/models'
      ) {
        if (!authorized(request)) return sendJson(response, 401, { error: 'unauthorized' });
        sendJson(response, 200, {
          object: 'list',
          data: [
            {
              id: FAKE_IMAGE_MODEL,
              object: 'image_model',
              name: 'Fake Painter',
              availability: 'available',
              download_bytes: 1_000_000,
              license: 'MIT',
              commercial_use: true,
              renders_text: true,
              prompt_style: 'sentences',
              hardware_tier: 'low',
              fit: { verdict: 'fits', reason: '' },
            },
          ],
        });
      } else if (
        options.images &&
        request.method === 'POST' &&
        url.pathname === '/v1/images/generations'
      ) {
        if (!authorized(request)) return sendJson(response, 401, { error: 'unauthorized' });
        const body = await readJson(request);
        images.push({ ...body, authorization: request.headers.authorization });
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
        });
        for (const step of [1, 2]) {
          response.write(
            `data: ${JSON.stringify({ type: 'progress', phase: 'sampling', step, total_steps: 2, seconds_per_step: 0.1 })}\n\n`,
          );
        }
        response.write(
          `data: ${JSON.stringify({
            type: 'done',
            b64_png: FAKE_PNG_BASE64,
            width: 1,
            height: 1,
            seed: typeof body.seed === 'number' ? body.seed : 7,
            model: FAKE_IMAGE_MODEL,
            steps: 2,
            duration_ms: 5,
          })}\n\n`,
        );
        response.end();
      } else if (request.method === 'POST' && url.pathname === '/v1/apps/register') {
        await readJson(request);
        registrations += 1;
        sendJson(response, 202, {
          status: 'pending',
          grantRequestId: 'grant-1',
          verificationRequired: true,
          verificationCode: FAKE_GEZEL_CODE,
        });
      } else if (request.method === 'GET' && url.pathname === '/v1/apps/grant/grant-1') {
        if (!approved) {
          const waitMs = Math.min(Number(url.searchParams.get('wait') ?? '1'), 5) * 1_000;
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              waiters.delete(done);
              resolve();
            };
            const timer = setTimeout(done, waitMs);
            waiters.add(done);
          });
        }
        sendJson(
          response,
          200,
          approved ? { status: 'approved', token: FAKE_GEZEL_TOKEN } : { status: 'pending' },
        );
      } else if (request.method === 'DELETE' && url.pathname.startsWith('/v1/apps/')) {
        response.writeHead(204).end();
      } else if (!authorized(request)) {
        sendJson(response, 401, { error: { code: 'unauthorized', message: 'Unauthorized' } });
      } else if (request.method === 'GET' && url.pathname === '/v1/knowledge/state') {
        sendJson(response, 200, {
          catalogs: knowledge
            ? [
                {
                  id: knowledge.catalog.id,
                  name: knowledge.catalog.name,
                  description: 'Fake reference articles.',
                  version: '1',
                  installedVersion: '1',
                  enabled: true,
                  updateAvailable: false,
                  downloadBytes: null,
                  documents: knowledge.passages.length,
                  state: 'installed',
                  percent: null,
                  message: null,
                },
              ]
            : [],
          reranker: { ready: true, downloading: false, message: null },
        });
      } else if (request.method === 'GET' && url.pathname === '/v1/knowledge/relevance') {
        sendJson(response, 200, {
          ready: true,
          downloading: false,
          percent: null,
          downloadBytes: null,
        });
      } else if (request.method === 'POST' && url.pathname === '/v1/knowledge/retrieve') {
        // Gezel's own validation: the SDK picks `auto`; older SDKs send `required`.
        const query = await readJson(request);
        retrievals.push(query);
        if (query.rerank !== 'required' && query.rerank !== 'auto') {
          sendJson(response, 422, { error: 'Invalid enum value' });
        } else {
          const passages = (knowledge?.passages ?? []).map((passage, index) => ({
            uri: `knowledge://fake/${knowledge!.catalog.id}/doc-${index + 1}#chunk=${'0'.repeat(31)}${index + 1}`,
            title: passage.title,
            text: passage.text,
            catalogId: knowledge!.catalog.id,
            version: '1',
          }));
          // The app's own passages (Gezel 1.3.5+), as Gezel treats them without
          // its relevance model: taking turns with catalog passages, a catalog
          // passage first, within the request's budget.
          const own = (Array.isArray(query.candidates) ? query.candidates : []).map(
            (candidate: { uri: string; title: string; text: string }) => ({
              uri: candidate.uri,
              title: candidate.title,
              text: candidate.text,
              catalogId: candidate.uri.slice('knowledge://local/'.length).split('/')[0],
              version: 'local',
            }),
          );
          if (!own.length) {
            sendJson(response, 200, { reranked: true, passages });
          } else {
            const fitted: typeof passages = [];
            let remaining = Number(query.maxCharacters);
            for (let index = 0; index < Math.max(passages.length, own.length); index += 1) {
              for (const passage of [passages[index], own[index]]) {
                if (!passage || remaining <= 0 || fitted.length >= Number(query.maxResults)) {
                  continue;
                }
                const text = passage.text.slice(0, remaining);
                fitted.push({ ...passage, text });
                remaining -= text.length;
              }
            }
            sendJson(response, 200, { reranked: false, passages: fitted });
          }
        }
      } else if (request.method === 'GET' && url.pathname === '/v1/models') {
        sendJson(response, 200, {
          object: 'list',
          data: [
            {
              id: FAKE_GEZEL_MODEL,
              object: 'model',
              // The App SDK validates the listing, and `created` is required.
              created: 0,
              owned_by: 'mlx',
              // As Gezel reports a model it runs here. Without it the model counts
              // as running elsewhere, and workspaces are not shared with it by default.
              locality: 'on-device',
              name: 'Fake Writer',
              context_window: options.contextWindow ?? 32_768,
              // Top-level, as Gezel sends it: older SDKs drop what they do not know.
              ...(options.turns
                ? {
                    tool_loop: {
                      supported: true,
                      transcript: 'wire',
                      max_tools: 32,
                      reliability: 'verified',
                    },
                    launch_context_window: options.contextWindow ?? 32_768,
                  }
                : {}),
            },
          ],
        });
      } else if (options.turns && request.method === 'POST' && url.pathname === '/v1/turns') {
        const body = await readJson(request);
        const turnId = `turn_${String(turns.length + 1).padStart(8, '0')}`;
        const live: LiveTurn = {
          record: {
            authorization: request.headers.authorization,
            request: body,
            results: [],
            finishReason: null,
          },
          cancelled: false,
          wake: null,
        };
        turns.push(live.record);
        liveTurns.set(turnId, live);
        // The app closing the stream stops the turn, as it does in Gezel.
        response.on('close', () => {
          live.cancelled = true;
          live.wake?.(null);
        });
        try {
          await streamScriptedTurn(
            response,
            turnId,
            live,
            options.turns,
            options.contextWindow ?? 32_768,
          );
        } finally {
          liveTurns.delete(turnId);
        }
      } else if (
        options.turns &&
        request.method === 'POST' &&
        /^\/v1\/turns\/[^/]+\/tool-results$/u.test(url.pathname)
      ) {
        const live = liveTurns.get(url.pathname.split('/')[3] ?? '');
        const result = await readJson(request);
        // First answer wins; a late or unknown one finds no turn waiting.
        if (!live?.wake) {
          sendJson(response, 404, { error: { code: 'turn_not_found', message: 'No such turn.' } });
        } else {
          live.wake(result);
          response.writeHead(204).end();
        }
      } else if (
        options.turns &&
        request.method === 'DELETE' &&
        /^\/v1\/turns\/[^/]+$/u.test(url.pathname)
      ) {
        const live = liveTurns.get(url.pathname.split('/')[3] ?? '');
        if (!live) {
          sendJson(response, 404, { error: { code: 'turn_not_found', message: 'No such turn.' } });
        } else {
          // The stream stays open to deliver `done` with what the turn had reached.
          live.cancelled = true;
          live.wake?.(null);
          response.writeHead(202).end();
        }
      } else if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const body = await readJson(request);
        const messages = (body.messages ?? []) as ChatMessage[];
        chats.push({
          authorization: request.headers.authorization,
          model: body.model,
          stream: body.stream,
          maxTokens: body.max_tokens,
          streamOptions: body.stream_options,
          messages,
          responseFormat: responseFormatName(body.response_format),
        });
        if (options.upstream) await streamUpstream(response, body, options.upstream);
        else if (
          !(await streamScripted(
            response,
            options.replies?.[chats.length - 1]?.text ??
              scriptedAnswer(messages, responseFormatName(body.response_format)),
            options.chunkDelayMs ?? 0,
            options.chatProgress,
            options.replies?.[chats.length - 1]?.finishReason,
          ))
        ) {
          abandonedStreams += 1;
        }
      } else {
        sendJson(response, 404, { error: { code: 'not_found', message: url.pathname } });
      }
    })().catch((error: unknown) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: { code: 'fake_failed', message: String(error) } });
      } else {
        response.destroy();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  fs.mkdirSync(path.join(options.home, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(options.home, 'runtime', 'port'), String(port), 'utf8');

  return {
    home: options.home,
    chats,
    turns,
    retrievals,
    get registrations() {
      return registrations;
    },
    get abandonedStreams() {
      return abandonedStreams;
    },
    images,
    approve() {
      approved = true;
      for (const wake of [...waiters]) wake();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The name of the reply format a request asks for, when it asks for one. */
function responseFormatName(format: unknown): string | undefined {
  if (!format || typeof format !== 'object') return undefined;
  const schema = (format as { json_schema?: { name?: unknown } }).json_schema;
  return typeof schema?.name === 'string' ? schema.name : undefined;
}
