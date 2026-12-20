/**
 * A record of failures the app chose to continue past.
 *
 * Much of DocBlocks deliberately carries on when something optional fails: a
 * settings flush at quit, a cleanup after a cancelled export, a probe for an
 * optional engine. Carrying on is right; leaving no trace is not. Call
 * `noteSwallowed(scope, error)` in such a `catch` instead of an empty block.
 *
 * Every surface keeps the latest entries in memory (`recentDiagnostics`). A
 * host that keeps a log receives each entry through `host.diagnostics.log`;
 * the desktop app writes them to a rotating file in the OS logs folder. A
 * process with no host bridge (Electron main, tests) installs its own sink.
 * Entries never leave the device.
 */

import type { DocBlocksHostAPI } from './types.js';

export type DiagnosticLevel = 'info' | 'warn' | 'error';

export interface DiagnosticEntry {
  /** ISO-8601 time the entry was recorded. */
  readonly at: string;
  readonly level: DiagnosticLevel;
  /** Short dotted name of the area, such as `settings.flush` or `renderer`. */
  readonly scope: string;
  readonly message: string;
}

/** What a host that keeps a log offers the renderer. */
export interface DocBlocksHostDiagnosticsAPI {
  /** Record one entry. Fire-and-forget: logging must never be awaited or fail a caller. */
  log(entry: DiagnosticEntry): void;
  /** Open the folder that holds the log files, when the host has one to show. */
  revealLogs?(): Promise<void>;
}

export const DIAGNOSTIC_LIMITS = Object.freeze({
  /** Entries kept in memory on every surface. */
  recentEntries: 50,
  messageCharacters: 2_000,
  scopeCharacters: 64,
  /** Entries one scope may forward to the host per minute; the rest are counted. */
  perScopePerMinute: 20,
});

const SCOPE_PATTERN = /^[a-z0-9][a-z0-9._:-]*$/u;
const LEVELS: ReadonlySet<string> = new Set(['info', 'warn', 'error']);
const MINUTE_MS = 60_000;

type DiagnosticSink = (entry: DiagnosticEntry) => void;

let sink: DiagnosticSink | null = null;
const recent: DiagnosticEntry[] = [];
const windows = new Map<string, { start: number; forwarded: number; dropped: number }>();

/**
 * Send entries somewhere other than the host bridge. Electron main uses this
 * for its log file; tests use it to observe. Pass null to restore the default.
 */
export function setDiagnosticsSink(next: DiagnosticSink | null): void {
  sink = next;
}

/** A failure the caller has decided to continue past. Never throws. */
export function noteSwallowed(scope: string, error: unknown): void {
  reportDiagnostic('warn', scope, error);
}

/** Record one diagnostic entry. Never throws, whatever `detail` is. */
export function reportDiagnostic(level: DiagnosticLevel, scope: string, detail: unknown): void {
  try {
    const entry = Object.freeze({
      at: new Date().toISOString(),
      level,
      scope: normalizeScope(scope),
      message: describeDiagnosticDetail(detail),
    });
    recent.push(entry);
    if (recent.length > DIAGNOSTIC_LIMITS.recentEntries) recent.shift();
    forward(entry);
  } catch {
    // Diagnostics are the last place a failure may surface from.
  }
}

/**
 * Record a page's uncaught errors and unhandled rejections. The browser still
 * reports them as usual; this only keeps a copy. Returns a function that stops.
 */
export function watchUncaughtErrors(target: EventTarget): () => void {
  const onError = (event: Event): void => {
    const error = event as ErrorEvent;
    reportDiagnostic('error', 'uncaught', error.error ?? error.message);
  };
  const onRejection = (event: Event): void => {
    reportDiagnostic('error', 'unhandled-rejection', (event as PromiseRejectionEvent).reason);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

/** The latest entries on this surface, oldest first. */
export function recentDiagnostics(): readonly DiagnosticEntry[] {
  return recent.slice();
}

/** Forget kept entries and rate windows. For tests. */
export function resetDiagnosticsForTests(): void {
  recent.length = 0;
  windows.clear();
  sink = null;
}

/** One line for any thrown value: `Name: message`, bounded, no stack. */
export function describeDiagnosticDetail(detail: unknown): string {
  let text: string;
  if (detail instanceof Error) {
    const code = (detail as { code?: unknown }).code;
    text = `${detail.name}: ${detail.message}${typeof code === 'string' ? ` (${code})` : ''}`;
  } else if (typeof detail === 'string') {
    text = detail;
  } else {
    try {
      text = JSON.stringify(detail) ?? String(detail);
    } catch {
      text = String(detail);
    }
  }
  // Keep each entry one line in a log file.
  const line = text.replace(/[\r\n]+/gu, ' ').trim();
  return line.length > DIAGNOSTIC_LIMITS.messageCharacters
    ? `${line.slice(0, DIAGNOSTIC_LIMITS.messageCharacters - 1)}…`
    : line || '(no detail)';
}

/**
 * Accept an entry from across a process boundary: exact shape, bounded
 * fields, known level. Returns null for anything else.
 */
export function parseDiagnosticEntry(value: unknown): DiagnosticEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 4 || !['at', 'level', 'scope', 'message'].every((key) => key in record)) {
    return null;
  }
  const { at, level, scope, message } = record;
  if (typeof at !== 'string' || at.length > 40 || Number.isNaN(Date.parse(at))) return null;
  if (typeof level !== 'string' || !LEVELS.has(level)) return null;
  if (
    typeof scope !== 'string' ||
    scope.length === 0 ||
    scope.length > DIAGNOSTIC_LIMITS.scopeCharacters ||
    !SCOPE_PATTERN.test(scope)
  ) {
    return null;
  }
  if (typeof message !== 'string' || message.length > DIAGNOSTIC_LIMITS.messageCharacters) {
    return null;
  }
  return Object.freeze({ at, level: level as DiagnosticLevel, scope, message });
}

function normalizeScope(scope: string): string {
  const lowered = scope.toLowerCase().slice(0, DIAGNOSTIC_LIMITS.scopeCharacters);
  return SCOPE_PATTERN.test(lowered) ? lowered : 'unscoped';
}

function forward(entry: DiagnosticEntry): void {
  const now = Date.parse(entry.at);
  const window = windows.get(entry.scope);
  if (!window || now - window.start >= MINUTE_MS) {
    if (window && window.dropped > 0) {
      deliver(
        Object.freeze({
          at: entry.at,
          level: 'warn',
          scope: entry.scope,
          message: `${window.dropped} more entries were not recorded in the last minute.`,
        }),
      );
    }
    windows.set(entry.scope, { start: now, forwarded: 1, dropped: 0 });
    deliver(entry);
    return;
  }
  if (window.forwarded >= DIAGNOSTIC_LIMITS.perScopePerMinute) {
    window.dropped += 1;
    return;
  }
  window.forwarded += 1;
  deliver(entry);
}

function deliver(entry: DiagnosticEntry): void {
  try {
    if (sink) {
      sink(entry);
      return;
    }
    const host = (globalThis as { docBlocksHost?: DocBlocksHostAPI }).docBlocksHost;
    host?.diagnostics?.log(entry);
  } catch {
    // A failing log must not become a second failure for the caller.
  }
}
