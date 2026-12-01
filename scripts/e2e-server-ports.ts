/**
 * The local servers the root E2E configs start: the site dev server
 * (playwright.config.ts and playwright.cross-browser.config.ts) and the
 * production preview (playwright.offline.config.ts).
 *
 * Each runs on its default port unless its variable names another. On a
 * default port, off CI, a suite reuses a server it finds already listening, so
 * `npm run test:e2e` can ride a developer's running `npm run dev`. A port named
 * in the variable is the caller's statement that it found that port free for
 * this run (the canonical gate assigns one, scripts/run-canonical-gate.ts), so
 * there the suite always starts its own server and fails loudly if something
 * got there first, rather than testing that server instead of the checkout.
 */
export const E2E_SERVERS = {
  site: {
    defaultPort: 5220,
    variable: 'DOCBLOCKS_E2E_SITE_PORT',
    purpose: 'site dev server',
  },
  offline: {
    defaultPort: 5230,
    variable: 'DOCBLOCKS_E2E_OFFLINE_PORT',
    purpose: 'offline preview server',
  },
} as const;

export type E2EServerName = keyof typeof E2E_SERVERS;

export interface E2EServer {
  readonly port: number;
  readonly url: string;
  /** Playwright `webServer.reuseExistingServer`. */
  readonly reuseExistingServer: boolean;
}

export function e2eServer(
  name: E2EServerName,
  environment: NodeJS.ProcessEnv = process.env,
): E2EServer {
  const { defaultPort, variable } = E2E_SERVERS[name];
  const assigned = environment[variable];
  const port = assigned ? parseAssignedPort(variable, assigned) : defaultPort;
  return {
    port,
    url: `http://localhost:${port}`,
    reuseExistingServer: !environment.CI && !assigned,
  };
}

function parseAssignedPort(variable: string, value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) {
    throw new Error(`${variable} must be an integer between 1024 and 65535, not "${value}".`);
  }
  return port;
}
