import { expect } from 'chai';
import {
  buildDocumentHash,
  parseDocumentHash,
  planStartup,
  type StartupInputs,
} from '../src/DocBlocksShell/startup-plan.js';
import { buildShellPageHash } from '../src/Home/shell-routes.js';

const base: StartupInputs = {
  hash: '',
  idRemap: {},
  launchView: 'last-document',
  lastState: null,
};

describe('startup plan', () => {
  it('opens nothing from the hash or memory on a true first run', () => {
    expect(planStartup(base)).to.deep.equal([]);
  });

  it('round-trips document routes, including spaces and nested paths', () => {
    const hash = buildDocumentHash('ws 1', '/notes/My plan.md');
    expect(parseDocumentHash(hash)).to.deep.equal({
      workspaceId: 'ws 1',
      filePath: '/notes/My plan.md',
    });
    expect(parseDocumentHash(buildDocumentHash('ws'))).to.deep.equal({
      workspaceId: 'ws',
      filePath: null,
    });
    expect(parseDocumentHash('#%E0%A4%A')).to.equal(null);
    expect(parseDocumentHash('')).to.equal(null);
  });

  it('tries the hash, then Home if asked for, then the last document, in that order', () => {
    const attempts = planStartup({
      ...base,
      hash: buildDocumentHash('ws-a', '/a.md'),
      launchView: 'home',
      lastState: { workspaceId: 'ws-b', filePath: '/b.md', view: 'wysiwyg' },
    });
    expect(attempts.map((attempt) => attempt.kind)).to.deep.equal([
      'document',
      'home',
      'last-document',
    ]);
  });

  it('only opens on Home when there is a last session to open', () => {
    expect(planStartup({ ...base, launchView: 'home' })).to.deep.equal([]);
  });

  it('remaps an old workspace id everywhere, and says what to rewrite', () => {
    const attempts = planStartup({
      ...base,
      hash: buildDocumentHash('old', '/a.md'),
      idRemap: { old: 'new' },
      lastState: { workspaceId: 'old', filePath: '/b.md', view: 'source' },
    });
    expect(attempts).to.deep.equal([
      { kind: 'document', workspaceId: 'new', filePath: '/a.md', replaceHash: '#new/a.md' },
      {
        kind: 'last-document',
        workspaceId: 'new',
        filePath: '/b.md',
        view: 'source',
        remappedState: { workspaceId: 'new', filePath: '/b.md', view: 'source' },
      },
    ]);
    const unchanged = planStartup({ ...base, hash: buildDocumentHash('same', '/a.md') });
    expect(unchanged[0]).to.include({ replaceHash: null });
  });

  it('tries a page route before reading the same hash as a document', () => {
    const attempts = planStartup({ ...base, hash: buildShellPageHash('ws', { kind: 'home' }) });
    expect(attempts[0]).to.deep.equal({ kind: 'page', workspaceId: 'ws', route: { kind: 'home' } });
  });

  it('never lets a malformed shared link become a workspace route', () => {
    const attempts = planStartup({
      ...base,
      hash: '#shared/not-a-real-payload',
      lastState: { workspaceId: 'ws', filePath: '/b.md', view: 'wysiwyg' },
    });
    expect(attempts).to.have.length(1);
    expect(attempts[0]!.kind).to.equal('shared-invalid');
  });
});
