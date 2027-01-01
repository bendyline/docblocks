/**
 * IPC channels as data: one definition per channel, used by both ends.
 *
 * A desktop host call crosses two processes. The main process registers a
 * handler under a channel name and validates each argument, which arrives as
 * `unknown` from an untrusted renderer; the preload exposes a function that
 * invokes that same name. Written by hand, that is a string literal and an
 * argument count on each side, and nothing but care keeps them in step.
 *
 * Here a channel is a value: its name, the arguments a caller may send, a
 * parser per argument, and (as a type) its result. Main registers it with
 * `handleTrustedChannel`; the preload calls it through `invoker`; the
 * compiler checks the table against the `DocBlocksHost*API` interfaces.
 * Validation is data, so it is unit tested without Electron.
 *
 * Parsers throw on anything they do not accept. They run in main, on input
 * from the renderer: never trust a value they have not returned.
 */

/** Accept one argument from across the boundary, or throw. */
export type WireParser<T> = (value: unknown) => T;

type ParsedArguments<P extends readonly WireParser<unknown>[]> = {
  -readonly [K in keyof P]: P[K] extends WireParser<infer T> ? T : never;
};

/** A request/response channel (`ipcRenderer.invoke` → `ipcMain.handle`). */
export interface HostChannel<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> {
  readonly name: string;
  /** Arguments a caller must send; trailing optional ones may be left off. */
  readonly minArguments: number;
  readonly maxArguments: number;
  /** Validate the raw arguments, in order, or throw. */
  parse(values: readonly unknown[]): Args;
  /** Never set: carries the result type from the table to both ends. */
  readonly resultType?: Result;
}

/** A one-way message (main → renderer events, or renderer → main notices). */
export interface HostEvent<Payload> {
  readonly name: string;
  /** Never set: carries the payload type. */
  readonly payloadType?: Payload;
}

const CHANNEL_NAME = /^[a-z][a-zA-Z0-9]*(?::[a-zA-Z0-9-]+)+$/u;

export const INVALID_ARGUMENT_COUNT = 'Invalid privileged IPC argument count';

/**
 * Define a channel: `hostChannel('fs:v2:stat', [instanceId, workspacePath]).returns<R>()`.
 * `optional` counts the trailing parsers a caller may omit; they receive `undefined`.
 */
export function hostChannel<const P extends readonly WireParser<unknown>[]>(
  name: string,
  parsers: P,
  optional = 0,
): { returns<Result>(): HostChannel<ParsedArguments<P>, Result> } {
  if (!CHANNEL_NAME.test(name)) throw new TypeError(`Invalid IPC channel name: ${name}`);
  if (!Number.isInteger(optional) || optional < 0 || optional > parsers.length) {
    throw new TypeError(`Invalid optional argument count for ${name}`);
  }
  const maxArguments = parsers.length;
  const minArguments = maxArguments - optional;
  return {
    returns<Result>() {
      return Object.freeze({
        name,
        minArguments,
        maxArguments,
        parse(values: readonly unknown[]): ParsedArguments<P> {
          if (values.length < minArguments || values.length > maxArguments) {
            throw new Error(INVALID_ARGUMENT_COUNT);
          }
          return parsers.map((parser, index) => parser(values[index])) as ParsedArguments<P>;
        },
      }) as HostChannel<ParsedArguments<P>, Result>;
    },
  };
}

export function hostEvent<Payload>(name: string): HostEvent<Payload> {
  if (!CHANNEL_NAME.test(name)) throw new TypeError(`Invalid IPC event name: ${name}`);
  return Object.freeze({ name });
}

/** The argument counts a channel accepts, for an argument-count guard. */
export function channelArgumentCounts(channel: HostChannel): readonly number[] {
  const counts: number[] = [];
  for (let count = channel.minArguments; count <= channel.maxArguments; count += 1) {
    counts.push(count);
  }
  return counts;
}

/** Arguments of a channel, for typing handlers and callers. */
export type ChannelArguments<C> = C extends HostChannel<infer Args, unknown> ? Args : never;
/** Result of a channel. */
export type ChannelResult<C> =
  C extends HostChannel<readonly unknown[], infer Result> ? Result : never;
