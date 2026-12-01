import { expect } from 'chai';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWorkspaceFolderMissing, missingWorkspaceIds } from '../main/workspace-presence.js';

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe('workspace presence', () => {
  let base: string;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'docblocks-workspace-presence-'));
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('reports only the workspaces whose folder is gone', async () => {
    const present = path.join(base, 'present');
    fs.mkdirSync(present);
    const file = path.join(base, 'file.md');
    fs.writeFileSync(file, '# not a folder\n');
    const missing = await missingWorkspaceIds([
      { id: 'present', rootPath: present },
      { id: 'deleted', rootPath: path.join(base, 'deleted') },
      { id: 'under-a-file', rootPath: path.join(file, 'child') },
      { id: 'now-a-file', rootPath: file },
    ]);
    expect(missing).to.deep.equal(['deleted', 'under-a-file', 'now-a-file']);
  });

  it('treats an unreadable folder as present', async () => {
    for (const code of ['EACCES', 'EPERM', 'EBUSY']) {
      const missing = await isWorkspaceFolderMissing('/denied', {
        stat: () => Promise.reject(errno(code)),
      });
      expect(missing, code).to.equal(false);
    }
  });

  it('treats a folder that does not answer in time as present', async () => {
    const started = Date.now();
    const missing = await isWorkspaceFolderMissing('//unreachable/share', {
      timeoutMs: 20,
      stat: () => new Promise(() => undefined),
    });
    expect(missing).to.equal(false);
    expect(Date.now() - started).to.be.lessThan(1_000);
  });
});
