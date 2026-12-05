/**
 * Tool turns through Gezel: its engine runs every round of the model, and each
 * tool call comes back here to be run by the renderer that asked for the turn.
 *
 * Typed against the pinned SDK, so a change to Gezel's turn contract fails
 * the typecheck here rather than a turn at run time. Whether a model can run
 * one is still the provider's to say (`tool_loop` in its model list): an
 * installed Gezel older than this SDK lists none, and Ask stays a plain chat.
 */
import { AI_TURN_LIMITS, parseAiChatProgress } from '@bendyline/docblocks/host';
import type {
  AiTurnCompletion,
  AiTurnEvent,
  AiTurnFinishReason,
  AiTurnMessage,
  AiTurnRequest,
  AiTurnToolCallPayload,
  AiTurnToolResult,
} from '@bendyline/docblocks/host';
import type {
  AppTurnFinishReason,
  AppTurnMessage,
  AppTurnTool,
  GezelApp,
} from '@bendyline/gezel-app-sdk';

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

/** The one SDK call a turn needs. */
export type GezelTurnClient = Pick<GezelApp, 'runTurn'>;

/**
 * An event as the SDK hands it over. Its type is Gezel's union, but the
 * contract lets any release add event types and fields, so it is read here
 * as data and anything unrecognized is dropped.
 */
interface GezelTurnEvent {
  readonly type: string;
  readonly [key: string]: unknown;
}

const FINISH_REASONS: Readonly<Record<AppTurnFinishReason, AiTurnFinishReason>> = {
  stop: 'stop',
  length: 'length',
  cancelled: 'cancelled',
  tool_limit: 'tool-limit',
  end_turn: 'end-turn',
};

/** A kept transcript entry, sent back to Gezel unchanged. */
function toGezelMessage(message: AiTurnMessage): AppTurnMessage {
  if (message.role !== 'assistant') return { ...message };
  const { toolCalls, ...rest } = message;
  return toolCalls ? { ...rest, toolCalls: toolCalls.map((call) => ({ ...call })) } : rest;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One of Gezel's turn events as the renderer reads it; null for those it does not. */
export function toTurnEvent(event: GezelTurnEvent): ProviderTurnEvent | null {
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
export function partialTranscript(error: unknown): readonly AiTurnMessage[] | undefined {
  const transcript = (error as { transcript?: unknown } | null)?.transcript;
  return Array.isArray(transcript) ? (transcript as readonly AiTurnMessage[]) : undefined;
}

/** A turn runner over Gezel's app client. */
export function gezelTurnRunner(client: GezelTurnClient): ProviderTurnRunner {
  return async (request, hooks, signal) => {
    let model = request.model;
    const result = await client.runTurn(
      {
        model: request.model,
        instructions: request.instructions,
        messages: request.history.map(toGezelMessage),
        input: request.input,
        ...(request.context ? { context: request.context } : {}),
        ...(request.limits ? { limits: { ...request.limits } } : {}),
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
        tools: request.tools.map(
          (tool): AppTurnTool => ({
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
          const mapped = toTurnEvent(event);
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
