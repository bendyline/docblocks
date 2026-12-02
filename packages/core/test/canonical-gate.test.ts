import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalGateScripts } from '../../../scripts/canonical-gate.js';
import { E2E_SERVERS, e2eServer } from '../../../scripts/e2e-server-ports.js';
import { isPortListening } from '../../../scripts/port-listener.js';
import {
  E2E_FALLBACK_AVOIDS,
  assignE2EPorts,
  describeHeldDefaultPorts,
  describeLeftoverServers,
  describeMovedPorts,
  e2ePortEnvironment,
  gateStepEnvironment,
  idleSleepGuardCommand,
} from '../../../scripts/run-canonical-gate.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('canonical gate E2E server ports', () => {
  const rootConfigs = {
    'playwright.config.ts': 'site',
    'playwright.cross-browser.config.ts': 'site',
    'playwright.offline.config.ts': 'offline',
  } as const;

  it('runs every root E2E server on the shared port contract', () => {
    for (const [config, server] of Object.entries(rootConfigs)) {
      const source = readFileSync(path.join(repoRoot, config), 'utf8');
      expect(source, config).to.include(`e2eServer('${server}')`);
      expect(source, config).to.match(/baseURL: \w+\.url,/u);
      expect(source, config).to.match(/url: \w+\.url,/u);
      expect(source, config).to.match(/reuseExistingServer: \w+\.reuseExistingServer,/u);
      expect(source, config).to.match(/--port \$\{\w+\.port\} --strictPort/u);
      expect(source, `${config} hard-codes a server origin`).not.to.match(/localhost:\d/u);
    }
  });

  it('keeps the default ports and reuses a running server only on them, off CI', () => {
    expect(e2eServer('site', {})).to.deep.equal({
      port: 5220,
      url: 'http://localhost:5220',
      reuseExistingServer: true,
    });
    expect(e2eServer('offline', { CI: 'true' })).to.deep.equal({
      port: 5230,
      url: 'http://localhost:5230',
      reuseExistingServer: false,
    });
    expect(e2eServer('site', { DOCBLOCKS_E2E_SITE_PORT: '5222' })).to.deep.equal({
      port: 5222,
      url: 'http://localhost:5222',
      reuseExistingServer: false,
    });
    expect(() => e2eServer('offline', { DOCBLOCKS_E2E_OFFLINE_PORT: 'next' })).to.throw(
      'DOCBLOCKS_E2E_OFFLINE_PORT must be an integer',
    );
  });

  it('sees a listening server and not a closed port', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    try {
      expect(await isPortListening(address.port)).to.equal(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(await isPortListening(address.port)).to.equal(false);
  });

  it('assigns the default ports when they are free', async () => {
    const assignments = await assignE2EPorts(async () => true);
    expect(assignments).to.deep.equal([
      { name: 'site', port: 5220 },
      { name: 'offline', port: 5230 },
    ]);
    expect(describeMovedPorts(assignments)).to.equal('');
  });

  it('steps around taken ports without landing on another server’s port', async () => {
    const taken = new Set([5220, 5222, 5230]);
    const assignments = await assignE2EPorts(async (port) => !taken.has(port));
    // 5221 is the desktop dev renderer's port; 5222 is taken.
    expect(assignments).to.deep.equal([
      { name: 'site', port: 5223 },
      { name: 'offline', port: 5231 },
    ]);
    for (const { port } of assignments) expect(E2E_FALLBACK_AVOIDS.has(port)).to.equal(false);
    expect(describeMovedPorts(assignments)).to.equal(
      'E2E site dev server on port 5223 (5220 is taken).\n' +
        'E2E offline preview server on port 5231 (5230 is taken).\n',
    );
  });

  it('hands the assigned ports to the E2E step without touching the source', () => {
    const source = { PATH: 'bin' };
    const environment = e2ePortEnvironment(
      [
        { name: 'site', port: 5223 },
        { name: 'offline', port: 5230 },
      ],
      source,
    );
    expect(environment).to.deep.equal({
      PATH: 'bin',
      [E2E_SERVERS.site.variable]: '5223',
      [E2E_SERVERS.offline.variable]: '5230',
    });
    expect(source).to.deep.equal({ PATH: 'bin' });
  });

  it('reports a held default port with what holds it instead of refusing', () => {
    const message = describeHeldDefaultPorts([{ port: 5230, listener: null }]);
    expect(message).to.include('starts its own E2E servers on the next free ports');
    expect(message).to.include('port 5230 (offline preview server):');
    expect(message).to.include('(the OS did not say which process it is)');
  });

  it('names the step that left a server running', () => {
    const message = describeLeftoverServers(
      [{ port: 5223, listener: null }],
      'npm run test:e2e:all',
    );
    expect(message).to.include('npm run test:e2e:all left a server running after it exited.');
    expect(message).to.include('port 5223:');
  });
});

describe('canonical gate idle-sleep guard', () => {
  it('holds a Mac awake until the gate process exits', () => {
    expect(idleSleepGuardCommand('darwin', 4242)).to.deep.equal({
      command: 'caffeinate',
      args: ['-i', '-w', '4242'],
    });
  });

  it('does nothing on other platforms', () => {
    expect(idleSleepGuardCommand('linux', 4242)).to.equal(null);
    expect(idleSleepGuardCommand('win32', 4242)).to.equal(null);
  });
});

describe('canonical gate step environment', () => {
  it('leaves steps before the build without the prebuilt flag', () => {
    const environment = gateStepEnvironment(false, { PATH: 'bin' });
    expect(environment).to.deep.equal({ PATH: 'bin' });
  });

  it('marks steps after the build as prebuilt without touching the source', () => {
    const source = { PATH: 'bin', npm_config_global_ignore_file: 'x' };
    const environment = gateStepEnvironment(true, source);
    expect(environment).to.deep.equal({ PATH: 'bin', DOCBLOCKS_E2E_PREBUILT: '1' });
    expect(source).to.deep.equal({ PATH: 'bin', npm_config_global_ignore_file: 'x' });
  });

  it('builds before every E2E step, so each one skips its local rebuild', () => {
    const build = canonicalGateScripts.indexOf('build');
    const e2eSteps = canonicalGateScripts.filter((script) => script.startsWith('test:e2e'));
    expect(build).to.be.at.least(0);
    expect(e2eSteps).to.have.length.greaterThan(0);
    for (const step of e2eSteps) {
      expect(canonicalGateScripts.indexOf(step), step).to.be.greaterThan(build);
    }
  });
});
