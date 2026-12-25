/**
 * Tool turns through a provider's turn call (Gezel's `runTurn`), as every
 * host that runs them uses it: the desktop's main process and the phone.
 *
 * The provider runs every round of the model; each tool call comes back here
 * and goes to whoever runs the turn's tools. The SDK call itself stays with
 * each host, typed against the SDK that host pins
 * (`providerTurnRunner((input, options) => app.runTurn(input, options))`), so
 * a change to the provider's contract fails that host's typecheck. What is
 * around the call is here once, so the two hosts cannot read a turn
 * differently.
 */

import { parseAiChatProgress } from './ai-wire-policy.js';
import {
  AI_TURN_LIMITS,
  type AiTurnCompletion,
  type AiTurnEvent,
  type AiTurnFinishReason,
  type AiTurnMessage,
  type AiTurnRequest,
  type AiTurnToolCallPayload,
  type AiTurnToolResult,
} from './ai-turns.js';

/** A turn as a host hands it to the provider: the model is resolved by then. */
export interface ProviderTurnRequest extends Omit<AiTurnRequest, 'model'> {
  readonly model: string;
}

/** Everything a turn reports before it ends. */
export type ProviderTurnEvent = Exclude<AiTurnEvent, { kind: 'done' | 'error' }>;

export interface ProviderTurnHooks {
  onEvent(event: ProviderTurnEvent): void;
  onToolCall(call: AiTurnToolCallPayload, signal: AbortSignal): Promise<AiTurnToolResult>;
}

export type ProviderTurnRunner = (
  request: ProviderTurnRequest,
  hooks: ProviderTurnHooks,
  signal: AbortSignal,
) => Promise<AiTurnCompletion>;

/** A transcript entry as the provider takes it back: the kept entry, its arrays copied. */
export type ProviderTurnMessage =
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    }
  | { role: 'tool'; toolCallId: string; content: string };

/** What a tool's handler is told about its call. */
export interface ProviderTurnToolContext {
  readonly callId: string;
  readonly signal: AbortSignal;
  readonly ordinal: number;
  readonly budgetChars: number;
  readonly contextWindow: number;
}

/** A tool as the provider's turn call takes it: its definition and its handler. */
export interface ProviderTurnTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  timeoutMs?: number;
  core?: boolean;
  handler(
    args: Record<string, unknown>,
    context: ProviderTurnToolContext,
  ): Promise<{ content: string; isError?: boolean; endTurn?: boolean | { text: string } }>;
}

export interface ProviderTurnInput {
  model: string;
  instructions: string;
  messages: ProviderTurnMessage[];
  input: string;
  context?: string;
  limits?: { maxToolCalls?: number; maxOutputTokens?: number };
  conversationId?: string;
  tools: ProviderTurnTool[];
}

/**
 * An event as the provider reports it. Its own type is a union, but the
 * contract lets any release add kinds and fields, so it is read as data and
 * anything unrecognized is dropped.
 */
export interface ProviderTurnWireEvent {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface ProviderTurnOptions {
  signal: AbortSignal;
  onEvent(event: ProviderTurnWireEvent): void;
}

export interface ProviderTurnResult {
  readonly text: string;
  readonly finishReason: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
  readonly transcript: readonly AiTurnMessage[];
  readonly complete: boolean;
}

const FINISH_REASONS: Readonly<Record<string, AiTurnFinishReason>> = {
  stop: 'stop',
  length: 'length',
  cancelled: 'cancelled',
  tool_limit: 'tool-limit',
  end_turn: 'end-turn',
};

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A kept transcript entry, sent back to the provider unchanged. */
function providerMessage(message: AiTurnMessage): ProviderTurnMessage {
  if (message.role !== 'assistant') return { ...message };
  const { toolCalls, ...rest } = message;
  return toolCalls ? { ...rest, toolCalls: toolCalls.map((call) => ({ ...call })) } : rest;
}

/** One of the provider's turn events as the renderer reads it; null for those it does not. */
export function providerTurnEvent(event: ProviderTurnWireEvent): ProviderTurnEvent | null {
  switch (event.type) {
    case 'turn.started': {
      const window = count(event.contextWindow);
      const history = event.history as Record<string, unknown> | undefined;
      const listing = event.toolListing;
      if (!window || (listing !== 'full' && listing !== 'compact' && listing !== 'core'))
        return null;
      return {
        kind: 'started',
        contextWindow: window,
        maxOutputTokens: count(event.maxOutputTokens) || null,
        toolListing: listing,
        history: {
          kept: count(history?.kept) ?? 0,
          trimmed: count(history?.trimmed) ?? 0,
          condensed: count(history?.condensed) ?? 0,
        },
      };
    }
    case 'progress': {
      const progress = parseAiChatProgress(event.progress);
      return progress ? { kind: 'progress', progress } : null;
    }
    case 'delta':
      return typeof event.content === 'string' && event.content
        ? { kind: 'delta', text: event.content }
        : null;
    case 'notice':
      return typeof event.message === 'string'
        ? { kind: 'notice', message: event.message.slice(0, 2_000) }
        : null;
    case 'tool.finished':
      return typeof event.callId === 'string' && typeof event.name === 'string'
        ? {
            kind: 'tool-finished',
            callId: event.callId,
            name: event.name,
            isError: event.isError === true,
            durationMs:
              typeof event.durationMs === 'number' && event.durationMs >= 0 ? event.durationMs : 0,
            truncated: event.truncated === true,
          }
        : null;
    case 'context': {
      const used = count(event.usedTokens);
      const window = count(event.window);
      return used !== null && window ? { kind: 'context', usedTokens: used, window } : null;
    }
    default:
      return null;
  }
}

/** The transcript a failed turn had produced, when the provider's error carries one. */
export function providerTurnPartialTranscript(
  error: unknown,
): readonly AiTurnMessage[] | undefined {
  const transcript = (error as { transcript?: unknown } | null)?.transcript;
  return Array.isArray(transcript) ? (transcript as readonly AiTurnMessage[]) : undefined;
}

/** A turn runner over one host's provider call. */
export function providerTurnRunner(
  run: (input: ProviderTurnInput, options: ProviderTurnOptions) => Promise<ProviderTurnResult>,
): ProviderTurnRunner {
  return async (request, hooks, signal) => {
    let model = request.model;
    const result = await run(
      {
        model: request.model,
        instructions: request.instructions,
        messages: request.history.map(providerMessage),
        input: request.input,
        ...(request.context ? { context: request.context } : {}),
        ...(request.limits ? { limits: { ...request.limits } } : {}),
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
        tools: request.tools.map(
          (tool): ProviderTurnTool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: { ...tool.parameters },
            ...(tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
            ...(tool.core ? { core: true } : {}),
            handler: async (args, context) => {
              const outcome = await hooks.onToolCall(
                {
                  callId: context.callId,
                  name: tool.name,
                  arguments: args,
                  ordinal: context.ordinal,
                  budgetCharacters: Math.max(
                    1,
                    Math.min(Math.floor(context.budgetChars), AI_TURN_LIMITS.toolResultCharacters),
                  ),
                  contextWindow: context.contextWindow,
                },
                context.signal,
              );
              return {
                content: outcome.text,
                ...(outcome.isError ? { isError: true } : {}),
                ...(outcome.endTurn ? { endTurn: outcome.endTurn } : {}),
              };
            },
          }),
        ),
      },
      {
        signal,
        onEvent: (event) => {
          if (event.type === 'turn.started' && typeof event.model === 'string' && event.model) {
            model = event.model;
          }
          const mapped = providerTurnEvent(event);
          if (mapped) hooks.onEvent(mapped);
        },
      },
    );
    return {
      text: result.text,
      model,
      finishReason: FINISH_REASONS[result.finishReason] ?? 'stop',
      usage: result.usage
        ? {
            promptTokens: count(result.usage.inputTokens) ?? 0,
            completionTokens: count(result.usage.outputTokens) ?? 0,
          }
        : null,
      append: result.transcript,
      complete: result.complete,
    };
  };
}
