import { execFile } from 'node:child_process';
import { createVersionCheckInvocation, type SetupVersionCommand } from './setupEnvironment.js';

/**
 * Reports the output of `node --version` or `npm --version` for the Setup
 * pane, or null when the command is missing or fails. Desktop VS Code only:
 * the web extension build swaps in setupVersionCheck.web.ts (see
 * web-extension-build.ts), because vscode.dev cannot run local programs and
 * its bundle should not carry process-spawning code.
 */
export function runVersionCheck(command: SetupVersionCommand): Promise<string | null> {
  const invocation = createVersionCheckInvocation(command, process.platform, process.env.ComSpec);
  // Editors launched from a macOS or Linux desktop often miss the PATH entries
  // a login shell adds for Homebrew and /usr/local installs.
  const extraPaths =
    process.platform === 'win32' ? '' : '/usr/local/bin:/opt/homebrew/bin:/opt/homebrew/sbin';
  const currentPath = process.env.PATH ?? '';
  const env = { ...process.env, PATH: extraPaths ? `${extraPaths}:${currentPath}` : currentPath };

  return new Promise((resolve) => {
    try {
      execFile(
        invocation.executable,
        [...invocation.args],
        { timeout: 15_000, maxBuffer: 16 * 1024, windowsHide: true, env },
        (error, stdout) => resolve(error ? null : stdout.slice(0, 256)),
      );
    } catch {
      resolve(null);
    }
  });
}
