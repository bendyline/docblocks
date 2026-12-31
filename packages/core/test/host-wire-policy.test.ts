import { expect } from 'chai';
import {
  HOST_WIRE_LIMITS,
  MAX_HOST_PINNED_DOCUMENTS,
  isBoundedBytePayload,
  isBoundedString,
  isTrustedRendererUrl,
  parseExternalHttpUrl,
  parseOpenExternalUrl,
  parseOpenRequest,
  parsePinnedMenuDocuments,
  parseSupportMailtoUrl,
} from '../src/host/index.js';

describe('host wire policy', () => {
  it('accepts only bounded NUL-free strings and byte payloads', () => {
    expect(isBoundedString('ok', 2, 1)).to.equal(true);
    expect(isBoundedString('too long', 2)).to.equal(false);
    expect(isBoundedString('bad\0value', 100)).to.equal(false);
    expect(isBoundedBytePayload(new Uint8Array(2), 2)).to.equal(true);
    expect(isBoundedBytePayload(new Uint8Array(3), 2)).to.equal(false);
  });

  it('canonicalizes HTTP(S) URLs and rejects credentials or other schemes', () => {
    expect(parseExternalHttpUrl('https://example.com/a/../b')).to.equal('https://example.com/b');
    expect(parseExternalHttpUrl('https://user:secret@example.com/')).to.equal(null);
    expect(parseExternalHttpUrl('file:///tmp/secret')).to.equal(null);
    expect(parseExternalHttpUrl('javascript:alert(1)')).to.equal(null);
    expect(parseExternalHttpUrl('data:text/html,<script>alert(1)</script>')).to.equal(null);
    expect(parseExternalHttpUrl('docblocks://open?path=/tmp/secret.md')).to.equal(null);
    expect(parseExternalHttpUrl('x'.repeat(HOST_WIRE_LIMITS.urlCharacters + 1))).to.equal(null);
  });

  it('opens email only to support, with at most a subject and a body', () => {
    const email = 'mailto:support@bendyline.com?subject=AI%20report&body=Line%20one%0D%0ATwo';
    expect(parseSupportMailtoUrl(email)).to.equal(email);
    expect(parseSupportMailtoUrl('mailto:support@bendyline.com')).to.equal(
      'mailto:support@bendyline.com',
    );
    expect(parseSupportMailtoUrl('mailto:someone@example.com?subject=Hi')).to.equal(null);
    expect(parseSupportMailtoUrl('mailto:support@bendyline.com,someone@example.com')).to.equal(
      null,
    );
    expect(parseSupportMailtoUrl('mailto:support@bendyline.com?cc=someone@example.com')).to.equal(
      null,
    );
    expect(parseSupportMailtoUrl('mailto:support@bendyline.com?to=someone@example.com')).to.equal(
      null,
    );
    expect(parseSupportMailtoUrl('mailto:support@bendyline.com?subject=a&subject=b')).to.equal(
      null,
    );
    expect(parseSupportMailtoUrl('mailto:support@bendyline.com#fragment')).to.equal(null);
    expect(
      parseSupportMailtoUrl(
        `mailto:support@bendyline.com?body=${'x'.repeat(HOST_WIRE_LIMITS.urlCharacters)}`,
      ),
    ).to.equal(null);
    expect(parseSupportMailtoUrl('https://example.com/')).to.equal(null);
  });

  it('lets openExternal take web links and support email, and nothing else', () => {
    expect(parseOpenExternalUrl('https://example.com/a/../b')).to.equal('https://example.com/b');
    expect(parseOpenExternalUrl('mailto:support@bendyline.com?subject=Hi')).to.equal(
      'mailto:support@bendyline.com?subject=Hi',
    );
    expect(parseOpenExternalUrl('mailto:someone@example.com')).to.equal(null);
    expect(parseOpenExternalUrl('file:///tmp/secret')).to.equal(null);
    expect(parseOpenExternalUrl('javascript:alert(1)')).to.equal(null);
    expect(parseExternalHttpUrl('mailto:support@bendyline.com')).to.equal(null);
  });

  it('requires the exact app host or configured development origin', () => {
    expect(isTrustedRendererUrl('app://docblocks/index.html')).to.equal(true);
    expect(isTrustedRendererUrl('app://other/index.html')).to.equal(false);
    expect(isTrustedRendererUrl('app://docblocks.example/index.html')).to.equal(false);
    expect(isTrustedRendererUrl('app://docblocks@evil.example/index.html')).to.equal(false);
    expect(isTrustedRendererUrl('app://docblocks:5221/index.html')).to.equal(false);
    expect(isTrustedRendererUrl('app:///index.html')).to.equal(false);
    expect(isTrustedRendererUrl('http://localhost:5221/src/main.tsx')).to.equal(false);
    expect(
      isTrustedRendererUrl('http://localhost:5221/src/main.tsx', 'http://localhost:5221'),
    ).to.equal(true);
    expect(isTrustedRendererUrl('http://127.0.0.1:5221/', 'http://localhost:5221')).to.equal(false);
    expect(isTrustedRendererUrl('https://localhost:5221/', 'http://localhost:5221')).to.equal(
      false,
    );
    expect(
      isTrustedRendererUrl('http://localhost:5221.evil.example/', 'http://localhost:5221'),
    ).to.equal(false);
  });

  it('parses only exact bounded open-request payloads', () => {
    expect(
      parseOpenRequest({ kind: 'workspace-file', workspaceId: 'workspace-1', path: '/notes.md' }),
    ).to.deep.equal({ kind: 'workspace-file', workspaceId: 'workspace-1', path: '/notes.md' });
    expect(
      parseOpenRequest({ kind: 'external-bundle', resourceId: 'grant-1', name: 'notes.dbk' }),
    ).to.deep.equal({ kind: 'external-bundle', resourceId: 'grant-1', name: 'notes.dbk' });
    expect(
      parseOpenRequest({
        kind: 'external-file',
        resourceId: 'grant-1',
        name: 'notes.md',
        absolutePath: 'C:\\secret.md',
      }),
    ).to.equal(null);
    expect(
      parseOpenRequest({
        kind: 'workspace-file',
        workspaceId: 'workspace-1',
        path: 'x'.repeat(HOST_WIRE_LIMITS.pathCharacters + 1),
      }),
    ).to.equal(null);
    expect(parseOpenRequest({ kind: 'workspace-home', workspaceId: 'workspace-1' })).to.deep.equal({
      kind: 'workspace-home',
      workspaceId: 'workspace-1',
    });
    expect(
      parseOpenRequest({ kind: 'workspace-home', workspaceId: 'workspace-1', path: '/notes.md' }),
    ).to.equal(null);
    expect(parseOpenRequest({ kind: 'workspace-home', workspaceId: '' })).to.equal(null);
    expect(parseOpenRequest({ kind: 'unknown' })).to.equal(null);
  });

  it('validates, de-duplicates, and caps pinned menu documents', () => {
    const valid = { workspaceId: 'ws-1', workspaceName: 'Notes', path: 'notes.md' };
    expect(parsePinnedMenuDocuments([valid])).to.deep.equal([valid]);

    // Non-arrays, malformed entries, extra keys, empty and oversized strings,
    // and NUL-bearing values are all dropped.
    expect(parsePinnedMenuDocuments('nope')).to.deep.equal([]);
    expect(parsePinnedMenuDocuments([null, 42, 'x', []])).to.deep.equal([]);
    expect(parsePinnedMenuDocuments([{ ...valid, extra: 1 }])).to.deep.equal([]);
    expect(
      parsePinnedMenuDocuments([{ workspaceId: 'ws-1', workspaceName: 'Notes' }]),
    ).to.deep.equal([]);
    expect(parsePinnedMenuDocuments([{ ...valid, path: '' }])).to.deep.equal([]);
    expect(parsePinnedMenuDocuments([{ ...valid, workspaceId: 'a\0b' }])).to.deep.equal([]);
    expect(
      parsePinnedMenuDocuments([
        { ...valid, path: 'x'.repeat(HOST_WIRE_LIMITS.pathCharacters + 1) },
      ]),
    ).to.deep.equal([]);

    // Duplicate (workspaceId, path) pairs collapse to the first occurrence.
    expect(parsePinnedMenuDocuments([valid, { ...valid, workspaceName: 'Renamed' }])).to.deep.equal(
      [valid],
    );

    // A different path under the same workspace is kept.
    const other = { ...valid, path: 'other.md' };
    expect(parsePinnedMenuDocuments([valid, other])).to.deep.equal([valid, other]);

    // The total is capped.
    const many = Array.from({ length: MAX_HOST_PINNED_DOCUMENTS + 10 }, (_unused, index) => ({
      workspaceId: 'ws-1',
      workspaceName: 'Notes',
      path: `doc-${index}.md`,
    }));
    expect(parsePinnedMenuDocuments(many)).to.have.length(MAX_HOST_PINNED_DOCUMENTS);
  });
});
