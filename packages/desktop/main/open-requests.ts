/**
 * Handles argv/open-file entry points — translates OS-delivered file paths
 * and docblocks:// URLs into renderer `open-request` events.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { OpenRequest } from '@bendyline/docblocks/host';
import type { BrowserWindow } from 'electron';
import { getWorkspaceRoots, isPathInside } from './workspace-roots.js';
import {
  grantExternalPath,
  revokeExternalOwner,
  revokeExternalResource,
} from './external-files.js';
import { bindOwnerGrantRevocation } from './owner-revocation.js';
import { APP } from './app-identity.js';
import { OPEN_EVENTS } from '@bendyline/docblocks/host/ipc';

const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd|mdx|txt)$/i;
const BUNDLE_EXT = /\.(dbk|zip)$/i;

export type ResolvedOpenRequest =
  | Extract<OpenRequest, { kind: 'workspace-file' | 'workspace-home' }>
  | { kind: 'external-file'; absolutePath: string; name: string }
  | { kind: 'external-bundle'; absolutePath: string; name: string };

function isExistingFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isLikelyMarkdownFile(candidate: string): boolean {
  if (!candidate) return false;
  if (!candidate.match(MARKDOWN_EXT)) return false;
  return isExistingFile(candidate);
}

function toWorkspaceFileRequest(
  candidate: string,
): Extract<OpenRequest, { kind: 'workspace-file' }> | null {
  const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(candidate);
  if (!isLikelyMarkdownFile(absolute)) return null;

  const workspaces = getWorkspaceRoots()
    .list()
    .sort((a, b) => b.rootPath.length - a.rootPath.length);
  const match = workspaces.find((w) => isPathInside(w.rootPath, absolute));
  if (!match) return null;

  const relativePath = path.relative(path.resolve(match.rootPath), absolute).replace(/\\/g, '/');
  if (!relativePath) return null;

  return {
    kind: 'workspace-file',
    workspaceId: match.id,
    path: `/${relativePath.replace(/^\/+/, '')}`,
  };
}

export function resolveOpenUrl(
  url: string,
): Extract<OpenRequest, { kind: 'workspace-file' }> | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== `${APP.deepLinkScheme}:`) return null;
    const filePath = parsed.searchParams.get('path');
    return filePath ? toWorkspaceFileRequest(filePath) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a plain file path (from argv or the macOS open-file event) into an
 * OpenRequest:
 *   - `.dbk`/`.zip` bundle          → external-bundle (unpacked transiently)
 *   - markdown file inside a workspace → workspace-file
 *   - markdown file elsewhere        → external-file (transient, saved in place)
 * External kinds are added to the session allowlist so the renderer can read
 * their bytes and save back.
 */
function resolveFilePath(candidate: string): ResolvedOpenRequest | null {
  const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(candidate);
  if (!isExistingFile(absolute)) return null;
  const name = path.basename(absolute);

  if (BUNDLE_EXT.test(absolute)) {
    return { kind: 'external-bundle', absolutePath: absolute, name };
  }

  if (!MARKDOWN_EXT.test(absolute)) return null;

  const inWorkspace = toWorkspaceFileRequest(absolute);
  if (inWorkspace) return inWorkspace;

  return { kind: 'external-file', absolutePath: absolute, name };
}

export function resolveOpenRequests(argv: readonly string[]): ResolvedOpenRequest[] {
  const requests: ResolvedOpenRequest[] = [];

  for (const arg of argv) {
    if (!arg || typeof arg !== 'string') continue;

    const request = arg.startsWith(`${APP.deepLinkScheme}://`)
      ? resolveOpenUrl(arg)
      : resolveFilePath(arg);
    if (request) requests.push(request);
  }

  return requests;
}

export function sendOpenRequest(win: BrowserWindow, request: ResolvedOpenRequest): boolean {
  if (request.kind === 'workspace-file' || request.kind === 'workspace-home') {
    try {
      win.webContents.send(OPEN_EVENTS.request.name, request satisfies OpenRequest);
      return true;
    } catch {
      // The renderer may have disappeared between the OS event and delivery.
      return false;
    }
  }

  const ownerId = win.webContents.id;
  let resourceId: string;
  try {
    // The path was valid when argv was resolved, but the file can disappear or
    // be replaced before authority is minted. Treat that as a stale request,
    // not an uncaught main-process exception.
    // A loose document's relative images live beside it; a bundle carries its own.
    resourceId = grantExternalPath(ownerId, request.absolutePath, {
      relativeMedia: request.kind === 'external-file',
    });
  } catch {
    return false;
  }
  const publicRequest: OpenRequest = {
    kind: request.kind,
    resourceId,
    name: request.name,
  };
  try {
    bindOwnerGrantRevocation(win.webContents, () => revokeExternalOwner(ownerId));
    win.webContents.send(OPEN_EVENTS.request.name, publicRequest);
    return true;
  } catch {
    // A token that never reached its renderer has no useful lifetime.
    revokeExternalResource(ownerId, resourceId);
    return false;
  }
}

/**
 * Scan argv for (a) absolute file paths that look like markdown files
 * and (b) docblocks:// URLs, then forward them to the renderer.
 */
export function handleOpenFileArg(win: BrowserWindow, argv: readonly string[]): void {
  for (const request of resolveOpenRequests(argv)) {
    sendOpenRequest(win, request);
  }
}

export function handleOpenUrl(win: BrowserWindow, url: string): void {
  const request = resolveOpenUrl(url);
  if (request) sendOpenRequest(win, request);
}
