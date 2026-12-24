import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test';
import path from 'path';
import type { NetworkChangeRetryOptions } from '../../../e2e/helpers/network-change-retry.js';
import { vscodeWebUrl } from './web-test-settings.js';

export function createVscodeWebE2EConfig(
  isCI: boolean,
): PlaywrightTestConfig<NetworkChangeRetryOptions> {
  return {
    testDir: '.',
    globalSetup: path.resolve(__dirname, 'global-setup.ts'),
    fullyParallel: false,
    forbidOnly: isCI,
    // Locally, one retry and only for a test a network change or a sleep broke
    // (see e2e/helpers/network-change-retry.ts). CI keeps its retries for any failure.
    retries: isCI ? 2 : 1,
    workers: 1,
    reporter: isCI ? 'github' : [['list'], ['html', { open: 'never' }]],
    timeout: 60_000,
    use: {
      baseURL: vscodeWebUrl,
      networkChangeRetriesOnly: !isCI,
      trace: 'on-first-retry',
      actionTimeout: 15_000,
    },
    projects: [
      {
        name: 'chromium',
        use: { ...devices['Desktop Chrome'] },
      },
    ],
  };
}

export default defineConfig(createVscodeWebE2EConfig(Boolean(process.env.CI)));
