import type { SetupVersionCommand } from './setupEnvironment.js';

/**
 * The web extension build's stand-in for setupVersionCheck.ts (swapped in by
 * web-extension-build.ts). vscode.dev cannot run local programs, so Node.js
 * and npm always read as not found there.
 */
export function runVersionCheck(_command: SetupVersionCommand): Promise<string | null> {
  return Promise.resolve(null);
}
