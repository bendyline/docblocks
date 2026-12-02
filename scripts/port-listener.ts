import { spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

/**
 * Who holds a local port, and whether anything still owns it.
 *
 * A dev server started from a shell that has since exited keeps running:
 * Windows never stops a process's children when it exits, and on macOS and
 * Linux they are reparented to init. Background shells in coding agents and
 * interrupted test runners leave servers behind this way, and the next run
 * finds the port taken by a process nobody remembers starting. This module
 * names that process and the command that started it, and says whether the
 * terminal, editor or runner that launched it is gone.
 */

/** Whether anything accepts connections on `port` at localhost. */
export function isPortListening(port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: 'localhost' });
    const finish = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** Whether a server could bind `port` at localhost, as Vite does. */
export function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host: 'localhost', exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

/** Free for a new server: nothing answers there and it can be bound. */
export async function isPortFree(port: number): Promise<boolean> {
  return !(await isPortListening(port)) && (await canListen(port));
}

/**
 * `preferred` when it is free, otherwise the first free port above it that is
 * not in `avoid` (which constrains only the fallbacks); null when none of the
 * next `span` ports is free.
 */
export async function nextFreePort(
  preferred: number,
  avoid: ReadonlySet<number>,
  isFree: (port: number) => Promise<boolean> = isPortFree,
  span = 50,
): Promise<number | null> {
  if (await isFree(preferred)) return preferred;
  for (let port = preferred + 1; port <= preferred + span && port <= 65_535; port++) {
    if (!avoid.has(port) && (await isFree(port))) return port;
  }
  return null;
}

export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  /** Executable base name, lower-cased, without `.exe`. */
  readonly name: string;
  readonly command: string;
  readonly started: Date | null;
}

export interface ListenerSnapshot {
  readonly listeners: readonly { readonly port: number; readonly pid: number }[];
  readonly processes: readonly ProcessEntry[];
}

export interface PortListener {
  readonly port: number;
  readonly process: ProcessEntry;
  /**
   * The outermost script runner (npm, node, a shell) in the chain that started
   * the server: the command someone ran. The listener itself when its parent
   * is not a script runner.
   */
  readonly launchedAs: ProcessEntry;
  /** The live terminal, editor or desktop process above `launchedAs`, if any. */
  readonly owner: ProcessEntry | null;
  /** Whatever launched `launchedAs` has exited, so nothing will ever stop this server. */
  readonly orphaned: boolean;
  /** Stops the server, and for an orphan the script runners left around it. */
  readonly stopCommand: string;
}

/**
 * Processes that run a command on someone's behalf rather than own a session.
 * An unbroken chain of these up to an exited parent is an orphan; a chain that
 * reaches anything else (a terminal, an editor, the desktop shell, a service
 * manager) still has an owner.
 */
const SCRIPT_RUNNERS = new Set([
  'node',
  'npm',
  'npx',
  'tsx',
  'cmd',
  'sh',
  'bash',
  'dash',
  'zsh',
  'pwsh',
  'powershell',
]);

function isScriptRunner(entry: ProcessEntry): boolean {
  return SCRIPT_RUNNERS.has(entry.name);
}

/**
 * The live process that started `child`, or null when that has exited. A pid
 * the OS has since reused shows up as a "parent" created after its child. On
 * macOS and Linux an orphan is reparented to init (pid 1).
 */
function liveParent(
  table: ReadonlyMap<number, ProcessEntry>,
  child: ProcessEntry,
  platform: NodeJS.Platform,
): ProcessEntry | null {
  if (child.ppid <= 0 || child.ppid === child.pid) return null;
  if (platform !== 'win32' && child.ppid === 1) return null;
  const parent = table.get(child.ppid);
  if (!parent) return null;
  if (parent.started && child.started && parent.started.getTime() > child.started.getTime()) {
    return null;
  }
  return parent;
}

export function identifyListener(
  snapshot: ListenerSnapshot,
  port: number,
  platform: NodeJS.Platform,
): PortListener | null {
  const pid = snapshot.listeners.find((listener) => listener.port === port)?.pid;
  if (pid === undefined) return null;
  const table = new Map(snapshot.processes.map((entry) => [entry.pid, entry]));
  const listener = table.get(pid);
  if (!listener) return null;

  let launchedAs = listener;
  let owner: ProcessEntry | null = null;
  const seen = new Set([listener.pid]);
  for (;;) {
    const parent = liveParent(table, launchedAs, platform);
    if (!parent || seen.has(parent.pid)) break;
    if (!isScriptRunner(parent)) {
      owner = parent;
      break;
    }
    seen.add(parent.pid);
    launchedAs = parent;
  }
  const orphaned = owner === null && isScriptRunner(launchedAs);
  return {
    port,
    process: listener,
    launchedAs,
    owner,
    orphaned,
    stopCommand:
      platform === 'win32'
        ? // `/T` takes the tree down from the given process: for an orphan,
          // the script runners left around it too; otherwise only the server,
          // never the terminal's own shell.
          `taskkill /PID ${(orphaned ? launchedAs : listener).pid} /T /F`
        : // A signal to npm or `sh -c` is not reliably forwarded; stopping the
          // server lets the npm and shell processes waiting on it exit.
          `kill ${listener.pid}`,
  };
}

export function normalizeProcessName(executable: string): string {
  const base = path.win32.basename(executable.trim()).replace(/^-/u, '');
  return base.toLowerCase().replace(/\.exe$/u, '');
}

const WINDOWS_SNAPSHOT_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort @(__PORTS__) | ForEach-Object {
  [pscustomobject]@{ port = [int]$_.LocalPort; pid = [int]$_.OwningProcess }
})
$processes = @(Get-CimInstance Win32_Process | ForEach-Object {
  $started = $null
  if ($_.CreationDate) { $started = $_.CreationDate.ToUniversalTime().ToString('o') }
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    ppid = [int]$_.ParentProcessId
    name = [string]$_.Name
    command = [string]$_.CommandLine
    started = $started
  }
})
ConvertTo-Json -Compress -Depth 3 -InputObject ([pscustomobject]@{ listeners = $listeners; processes = $processes })
`;

interface RawWindowsSnapshot {
  readonly listeners?: readonly { readonly port?: unknown; readonly pid?: unknown }[];
  readonly processes?: readonly {
    readonly pid?: unknown;
    readonly ppid?: unknown;
    readonly name?: unknown;
    readonly command?: unknown;
    readonly started?: unknown;
  }[];
}

export function parseWindowsSnapshot(json: string): ListenerSnapshot | null {
  let raw: RawWindowsSnapshot;
  try {
    raw = JSON.parse(json) as RawWindowsSnapshot;
  } catch {
    return null;
  }
  const listeners = (raw.listeners ?? []).flatMap((entry) =>
    typeof entry.port === 'number' && typeof entry.pid === 'number'
      ? [{ port: entry.port, pid: entry.pid }]
      : [],
  );
  const processes = (raw.processes ?? []).flatMap((entry): ProcessEntry[] => {
    if (typeof entry.pid !== 'number' || typeof entry.ppid !== 'number') return [];
    const started = typeof entry.started === 'string' ? new Date(entry.started) : null;
    return [
      {
        pid: entry.pid,
        ppid: entry.ppid,
        name: normalizeProcessName(typeof entry.name === 'string' ? entry.name : ''),
        command: typeof entry.command === 'string' ? entry.command : '',
        started: started && !Number.isNaN(started.getTime()) ? started : null,
      },
    ];
  });
  return { listeners, processes };
}

/** `ps -o pid=,ppid=,lstart=,args=` under LC_ALL=C: lstart reads "Tue Nov 24 12:07:16 2026". */
const PS_LINE =
  /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/u;

export function parsePsTable(output: string): ProcessEntry[] {
  return output.split(/\r?\n/u).flatMap((line): ProcessEntry[] => {
    const match = PS_LINE.exec(line);
    if (!match) return [];
    const [, pid, ppid, lstart, command] = match;
    const started = new Date(lstart.replace(/\s+/gu, ' '));
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        name: normalizeProcessName(command.split(/\s+/u)[0] ?? ''),
        command: command.trim(),
        started: Number.isNaN(started.getTime()) ? null : started,
      },
    ];
  });
}

function windowsSnapshot(ports: readonly number[]): ListenerSnapshot | null {
  const script = WINDOWS_SNAPSHOT_SCRIPT.replace('__PORTS__', ports.join(','));
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 30_000, windowsHide: true },
  );
  return result.status === 0 ? parseWindowsSnapshot(result.stdout) : null;
}

function posixSnapshot(ports: readonly number[]): ListenerSnapshot | null {
  const listeners: { port: number; pid: number }[] = [];
  for (const port of ports) {
    const lsof = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    const pid = lsof.status === 0 ? Number(lsof.stdout.split(/\s+/u).find(Boolean)) : NaN;
    if (Number.isInteger(pid)) listeners.push({ port, pid });
  }
  if (listeners.length === 0) return null;
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,lstart=,args='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10_000,
  });
  return ps.status === 0 ? { listeners, processes: parsePsTable(ps.stdout) } : null;
}

export interface BusyPort {
  readonly port: number;
  /** Null when the OS would not say (no lsof, no PowerShell, another user's process). */
  readonly listener: PortListener | null;
}

/** The ports in `ports` that something listens on, and what that is. */
export async function findBusyPorts(ports: readonly number[]): Promise<BusyPort[]> {
  const busy: number[] = [];
  for (const port of ports) if (await isPortListening(port)) busy.push(port);
  if (busy.length === 0) return [];
  const snapshot = process.platform === 'win32' ? windowsSnapshot(busy) : posixSnapshot(busy);
  return busy.map((port) => ({
    port,
    listener: snapshot ? identifyListener(snapshot, port, process.platform) : null,
  }));
}

function formatTime(date: Date | null): string {
  if (!date) return 'at an unknown time';
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function shorten(command: string, limit = 160): string {
  const flat = command.replace(/\s+/gu, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

function describeProcess(entry: ProcessEntry): string {
  return `pid ${entry.pid}: ${shorten(entry.command) || entry.name}`;
}

/** Indented lines naming what holds a port, whether anything owns it, and how to stop it. */
export function describeListener(listener: PortListener | null, indent = '    '): string[] {
  if (!listener) return [`${indent}(the OS did not say which process it is)`];
  const { process: server, launchedAs, owner, orphaned } = listener;
  const lines = [
    `${indent}pid ${server.pid} (${server.name}), started ${formatTime(server.started)}: ${shorten(server.command) || server.name}`,
  ];
  if (launchedAs.pid !== server.pid)
    lines.push(`${indent}launched as ${describeProcess(launchedAs)}`);
  if (orphaned) {
    lines.push(`${indent}orphaned: whatever started it has exited, so nothing will stop it`);
  } else if (owner) {
    lines.push(`${indent}owned by ${owner.name} (pid ${owner.pid}), still running`);
  }
  lines.push(`${indent}stop it with: ${listener.stopCommand}`);
  return lines;
}
