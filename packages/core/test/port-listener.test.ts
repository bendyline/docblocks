import { expect } from 'chai';
import net from 'node:net';
import {
  type ListenerSnapshot,
  type ProcessEntry,
  canListen,
  describeListener,
  identifyListener,
  nextFreePort,
  normalizeProcessName,
  parsePsTable,
  parseWindowsSnapshot,
} from '../../../scripts/port-listener.js';

function entry(
  pid: number,
  ppid: number,
  name: string,
  command: string,
  started = '2026-11-30T14:49:09Z',
): ProcessEntry {
  return { pid, ppid, name, command, started: new Date(started) };
}

function snapshot(listenerPid: number, processes: ProcessEntry[]): ListenerSnapshot {
  return { listeners: [{ port: 5220, pid: listenerPid }], processes };
}

describe('port listener identification', () => {
  // The chain found holding 5220 on 2026-11-30: `npm run site` started from a
  // coding agent's background Git Bash, whose shell (55280) had exited.
  const agentOrphan = [
    entry(31520, 46048, 'node', '"node" "d:\\gh\\docblocks\\node_modules\\vite\\bin\\vite.js"'),
    entry(46048, 34276, 'cmd', 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c vite'),
    entry(34276, 55968, 'node', '"node" "npm-cli.js" run dev -w docblocks-site'),
    entry(55968, 9536, 'cmd', 'cmd.exe /d /s /c tsx scripts/build-linked-squisq.ts && npm run dev'),
    entry(9536, 54908, 'node', 'node.exe npm-cli.js run site'),
    entry(54908, 55716, 'bash', '"bash.exe" "/c/Program Files/nodejs/npm" run site'),
    entry(55716, 55280, 'bash', '"bash.exe" "/c/Program Files/nodejs/npm" run site'),
  ];

  it('names an orphan from an exited shell and stops its whole tree on Windows', () => {
    const listener = identifyListener(snapshot(31520, agentOrphan), 5220, 'win32');
    expect(listener?.orphaned).to.equal(true);
    expect(listener?.owner).to.equal(null);
    expect(listener?.launchedAs.pid).to.equal(55716);
    expect(listener?.stopCommand).to.equal('taskkill /PID 55716 /T /F');
    const lines = describeListener(listener ?? null).join('\n');
    expect(lines).to.include('pid 31520 (node)');
    expect(lines).to.include(
      'launched as pid 55716: "bash.exe" "/c/Program Files/nodejs/npm" run site',
    );
    expect(lines).to.include('orphaned: whatever started it has exited');
    expect(lines).to.include('stop it with: taskkill /PID 55716 /T /F');
  });

  it('treats a reused parent pid as an exited parent', () => {
    const reused = entry(55280, 4, 'svchost', 'svchost.exe -k netsvcs', '2026-11-30T20:00:00Z');
    const listener = identifyListener(snapshot(31520, [...agentOrphan, reused]), 5220, 'win32');
    expect(listener?.orphaned).to.equal(true);
    expect(listener?.owner).to.equal(null);
  });

  it('leaves a dev server in a live terminal owned, and stops only the server', () => {
    const processes = [
      entry(300, 200, 'node', 'node vite.js'),
      entry(200, 150, 'cmd', 'cmd.exe /d /s /c vite'),
      entry(150, 100, 'node', 'node npm-cli.js run dev'),
      entry(100, 50, 'pwsh', 'pwsh.exe -NoLogo'),
      entry(50, 10, 'windowsterminal', 'WindowsTerminal.exe'),
    ];
    const listener = identifyListener(snapshot(300, processes), 5220, 'win32');
    expect(listener?.orphaned).to.equal(false);
    expect(listener?.owner?.name).to.equal('windowsterminal');
    expect(listener?.launchedAs.pid).to.equal(100);
    expect(listener?.stopCommand).to.equal('taskkill /PID 300 /T /F');
    expect(describeListener(listener ?? null).join('\n')).to.include(
      'owned by windowsterminal (pid 50), still running',
    );
  });

  it('calls a script runner reparented to init an orphan on macOS and Linux', () => {
    const processes = [
      entry(900, 800, 'node', 'node vite.js'),
      entry(800, 1, 'node', 'node npm-cli.js run dev'),
      entry(1, 0, 'launchd', '/sbin/launchd'),
    ];
    const listener = identifyListener(snapshot(900, processes), 5220, 'darwin');
    expect(listener?.orphaned).to.equal(true);
    expect(listener?.launchedAs.pid).to.equal(800);
    expect(listener?.stopCommand).to.equal('kill 900');
  });

  it('does not call a daemon under init an orphan', () => {
    const processes = [entry(700, 1, 'postgres', '/usr/lib/postgresql/bin/postgres')];
    const listener = identifyListener(snapshot(700, processes), 5220, 'linux');
    expect(listener?.orphaned).to.equal(false);
    expect(listener?.launchedAs.pid).to.equal(700);
  });

  it('returns null when the OS named no listener for the port', () => {
    expect(identifyListener({ listeners: [], processes: agentOrphan }, 5220, 'win32')).to.equal(
      null,
    );
  });

  it('normalizes executable names across platforms', () => {
    expect(normalizeProcessName('C:\\Program Files\\nodejs\\node.exe')).to.equal('node');
    expect(normalizeProcessName('Code.exe')).to.equal('code');
    expect(normalizeProcessName('/bin/zsh')).to.equal('zsh');
    expect(normalizeProcessName('-zsh')).to.equal('zsh');
  });

  it('parses the PowerShell snapshot and skips malformed rows', () => {
    const parsed = parseWindowsSnapshot(
      JSON.stringify({
        listeners: [{ port: 5220, pid: 31520 }, { port: 'x' }],
        processes: [
          {
            pid: 31520,
            ppid: 46048,
            name: 'node.exe',
            command: '"node" vite.js',
            started: '2026-11-30T14:49:09.0000000Z',
          },
          { pid: 4, ppid: 0, name: 'System', command: '', started: null },
          { name: 'no pid' },
        ],
      }),
    );
    expect(parsed?.listeners).to.deep.equal([{ port: 5220, pid: 31520 }]);
    expect(parsed?.processes.map(({ pid, name }) => [pid, name])).to.deep.equal([
      [31520, 'node'],
      [4, 'system'],
    ]);
    expect(parsed?.processes[0].started?.toISOString()).to.equal('2026-11-30T14:49:09.000Z');
    expect(parsed?.processes[1].started).to.equal(null);
    expect(parseWindowsSnapshot('not json')).to.equal(null);
  });

  it('parses ps output with lstart dates and spaced arguments', () => {
    const table = parsePsTable(
      [
        '    1     0 Mon Nov  2 08:00:01 2026 /sbin/launchd',
        '  800     1 Tue Nov 24 12:07:16 2026 node /repo/node_modules/npm/bin/npm-cli.js run dev',
        'garbage line',
      ].join('\n'),
    );
    expect(table.map(({ pid, ppid, name }) => [pid, ppid, name])).to.deep.equal([
      [1, 0, 'launchd'],
      [800, 1, 'node'],
    ]);
    expect(table[1].command).to.equal('node /repo/node_modules/npm/bin/npm-cli.js run dev');
    expect(table[1].started?.getFullYear()).to.equal(2026);
  });
});

describe('free port selection', () => {
  it('prefers the default and skips taken and avoided ports', async () => {
    const taken = new Set([5220, 5222]);
    const isFree = async (port: number) => !taken.has(port);
    expect(await nextFreePort(5230, new Set(), isFree)).to.equal(5230);
    expect(await nextFreePort(5220, new Set([5221]), isFree)).to.equal(5223);
    // The avoid list constrains fallbacks, never the preferred port itself.
    expect(await nextFreePort(5221, new Set([5221]), isFree)).to.equal(5221);
    expect(await nextFreePort(5220, new Set(), async () => false, 5)).to.equal(null);
  });

  it('cannot bind a port a server holds', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    try {
      expect(await canListen(address.port)).to.equal(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(await canListen(address.port)).to.equal(true);
  });
});
