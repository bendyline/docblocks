import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalGateArguments,
  canonicalGateCommand,
  canonicalGateScripts,
} from './canonical-gate.js';
import { E2E_SERVERS, type E2EServerName } from './e2e-server-ports.js';
import {
  type BusyPort,
  describeListener,
  findBusyPorts,
  isPortFree,
  nextFreePort,
} from './port-listener.js';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');
const npmCli = path.join(repoRoot, 'node_modules', 'npm', 'bin', 'npm-cli.js');

export function npmChildEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const environment = { ...source };

  // npm 12 exports this former npm configuration default to lifecycle scripts.
  // The repository-pinned npm 11.19.1 correctly owns nested commands, but it
  // treats the inherited npm-12-only value as an unknown environment setting
  // and repeats a warning for every nested `npm run`. It has no npm 11 meaning,
  // so remove exactly this compatibility artifact before starting that CLI.
  for (const name of Object.keys(environment)) {
    if (name.toLowerCase().replaceAll('-', '_') === 'npm_config_global_ignore_file') {
      delete environment[name];
    }
  }

  return environment;
}

/**
 * Steps after the gate's own `build` get DOCBLOCKS_E2E_PREBUILT, so the E2E
 * web servers start from that build instead of repeating it inside their
 * startup timeouts.
 */
export function gateStepEnvironment(
  afterBuild: boolean,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment = npmChildEnvironment(source);
  if (afterBuild) environment.DOCBLOCKS_E2E_PREBUILT = '1';
  return environment;
}

export function runNpmStep(
  script: string,
  environment: NodeJS.ProcessEnv = npmChildEnvironment(),
): number {
  const result = spawnSync(process.execPath, [npmCli, ...canonicalGateArguments(script)], {
    cwd: repoRoot,
    env: environment,
    shell: false,
    stdio: 'inherit',
    windowsHide: true,
  });

  if (result.error) throw result.error;
  if (result.signal) {
    process.stderr.write(`${canonicalGateCommand(script)} terminated by ${result.signal}.\n`);
    return 1;
  }
  return result.status ?? 1;
}

const E2E_SERVER_NAMES = Object.keys(E2E_SERVERS) as E2EServerName[];

/**
 * Ports an E2E server never falls forward onto: the other servers' defaults,
 * and the desktop dev renderer's 5221 (packages/desktop/vite.config.ts), so a
 * gate run never takes the port `npm run dev:desktop` needs.
 */
export const E2E_FALLBACK_AVOIDS: ReadonlySet<number> = new Set([
  ...E2E_SERVER_NAMES.map((name) => E2E_SERVERS[name].defaultPort),
  5221,
]);

export interface E2EPortAssignment {
  readonly name: E2EServerName;
  readonly port: number;
}

/**
 * A free port for each root E2E server, its default when free. A server
 * already on a default port (a developer's `npm run dev`, or one orphaned by
 * an exited shell) would otherwise be reused by Playwright off CI and tested
 * instead of this checkout; one started before a Squisq link, unlink or `npm
 * install` serves the old dependencies and fails every outside-in document
 * test. The suites start their own server on the assigned port instead
 * (scripts/e2e-server-ports.ts).
 */
export async function assignE2EPorts(
  isFree: (port: number) => Promise<boolean> = isPortFree,
): Promise<E2EPortAssignment[]> {
  const avoid = new Set(E2E_FALLBACK_AVOIDS);
  const assignments: E2EPortAssignment[] = [];
  for (const name of E2E_SERVER_NAMES) {
    const { defaultPort, purpose } = E2E_SERVERS[name];
    const port = await nextFreePort(defaultPort, avoid, isFree);
    if (port === null) {
      throw new Error(`No free port for the ${purpose} at or above ${defaultPort}.`);
    }
    avoid.add(port);
    assignments.push({ name, port });
  }
  return assignments;
}

export function e2ePortEnvironment(
  assignments: readonly E2EPortAssignment[],
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const environment = { ...source };
  for (const { name, port } of assignments) environment[E2E_SERVERS[name].variable] = String(port);
  return environment;
}

function purposeOfPort(port: number): string {
  const name = E2E_SERVER_NAMES.find((candidate) => E2E_SERVERS[candidate].defaultPort === port);
  return name ? E2E_SERVERS[name].purpose : 'E2E server';
}

/** What already holds a default E2E port, reported before the run, not refused. */
export function describeHeldDefaultPorts(held: readonly BusyPort[]): string {
  return [
    'A server is already listening on a default E2E port. This run leaves it alone and starts its own E2E servers on the next free ports.',
    ...held.flatMap(({ port, listener }) => [
      `  port ${port} (${purposeOfPort(port)}):`,
      ...describeListener(listener),
    ]),
    '',
  ].join('\n');
}

export function describeMovedPorts(assignments: readonly E2EPortAssignment[]): string {
  const moved = assignments.filter(({ name, port }) => port !== E2E_SERVERS[name].defaultPort);
  return moved
    .map(
      ({ name, port }) =>
        `E2E ${E2E_SERVERS[name].purpose} on port ${port} (${E2E_SERVERS[name].defaultPort} is taken).\n`,
    )
    .join('');
}

/** A server an E2E step started and left running after it exited. */
export function describeLeftoverServers(leftovers: readonly BusyPort[], step: string): string {
  return [
    `${step} left a server running after it exited. The next run will step around it, but it holds the port until stopped.`,
    ...leftovers.flatMap(({ port, listener }) => [
      `  port ${port}:`,
      ...describeListener(listener),
    ]),
    '',
  ].join('\n');
}

/**
 * The assigned ports that are still taken once an E2E step has exited. The
 * port was free just before the step, so a listener now is almost certainly
 * one of its servers. Playwright stops its web servers as it exits; the grace
 * period covers the OS releasing the socket.
 */
async function findLeftoverServers(
  assignments: readonly E2EPortAssignment[],
  graceMs = 3_000,
): Promise<BusyPort[]> {
  const ports = assignments.map(({ port }) => port);
  const deadline = Date.now() + graceMs;
  for (;;) {
    const busy = await findBusyPorts(ports);
    if (busy.length === 0 || Date.now() >= deadline) return busy;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * The command that keeps this machine awake for the gate, or null where none
 * is needed. The gate runs for 40 minutes or more, long enough for a Mac on
 * battery with its display off to idle-sleep mid-run. Every test in flight
 * then freezes, and its waits all expire together on wake, as unrelated
 * failures written in the same second (burn-ins on 2026-11-23 and
 * 2026-11-26). `caffeinate -i` holds an assertion against idle sleep, on
 * battery too, without keeping the display on; `-w` ends it when the gate's
 * process exits, however it exits. Closing the lid still sleeps the Mac; the
 * E2E suites then name the sleep and retry the test it broke once the lid is
 * open (e2e/helpers/machine-sleep.ts).
 */
export function idleSleepGuardCommand(
  platform: NodeJS.Platform,
  pid: number,
): { command: string; args: string[] } | null {
  if (platform !== 'darwin') return null;
  return { command: 'caffeinate', args: ['-i', '-w', String(pid)] };
}

function preventIdleSleep(): void {
  const guard = idleSleepGuardCommand(process.platform, process.pid);
  if (!guard) return;
  const child = spawn(guard.command, guard.args, { stdio: 'ignore' });
  // Without caffeinate the gate runs as it always has.
  child.on('error', () => undefined);
  child.unref();
}

export async function runCanonicalGate(): Promise<number> {
  preventIdleSleep();
  // Named up front, while the build runs, rather than buried in E2E output
  // forty minutes later.
  const held = await findBusyPorts(E2E_SERVER_NAMES.map((name) => E2E_SERVERS[name].defaultPort));
  if (held.length > 0) process.stderr.write(describeHeldDefaultPorts(held));

  let built = false;
  for (const script of canonicalGateScripts) {
    let environment = gateStepEnvironment(built);
    // Assigned immediately before each E2E step, so nothing has time to take
    // the port between the check and Playwright starting its server there.
    const assignments = script.startsWith('test:e2e') ? await assignE2EPorts() : [];
    if (assignments.length > 0) {
      environment = e2ePortEnvironment(assignments, environment);
      process.stdout.write(describeMovedPorts(assignments));
    }
    const status = runNpmStep(script, environment);
    if (assignments.length > 0) {
      const leftovers = await findLeftoverServers(assignments);
      if (leftovers.length > 0) {
        process.stderr.write(describeLeftoverServers(leftovers, canonicalGateCommand(script)));
      }
    }
    if (status !== 0) {
      process.stderr.write(
        `Canonical gate stopped because ${canonicalGateCommand(script)} failed with exit code ${status}. Later steps were not run.\n`,
      );
      return status;
    }
    if (script === 'build') built = true;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  process.exitCode = await runCanonicalGate();
}
