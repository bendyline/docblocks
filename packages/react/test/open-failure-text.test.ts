import { expect } from 'chai';
import { FsError } from '@bendyline/docblocks/filesystem';
import { openFailureText } from '../src/DocBlocksShell/open-failure-text.js';

const ONEDRIVE = '/Users/mike/Library/CloudStorage/OneDrive-Personal/notes';

describe('openFailureText', () => {
  it('explains a cloud file that could not be downloaded, naming the service', () => {
    const error = new FsError('unavailable', 'ETIMEDOUT: connection timed out, read');
    expect(openFailureText(error, 'prompts_recurring', ONEDRIVE)).to.equal(
      "“prompts_recurring” couldn't be downloaded from OneDrive. Check that OneDrive is running and you're online, then try again.",
    );
    expect(
      openFailureText(error, 'notes', '/Users/mike/Library/Mobile Documents/com~apple~CloudDocs'),
    ).to.equal(
      "“notes” couldn't be downloaded from iCloud Drive. Check that you're online, then try again.",
    );
    expect(openFailureText(error, 'notes', '/Volumes/share/notes')).to.equal(
      "“notes” couldn't be downloaded. Check that you're online and that the app that syncs this folder is running, then try again.",
    );
  });

  it('never shows the raw system message', () => {
    for (const code of ['io', 'unavailable', 'not-found', 'permission-denied', 'busy'] as const) {
      const text = openFailureText(new FsError(code, 'EIO: i/o error, read'), 'notes', ONEDRIVE);
      expect(text, code).to.not.contain('EIO');
      expect(text, code).to.contain('“notes”');
    }
    expect(openFailureText(new TypeError('x is undefined'), 'notes', null)).to.equal(
      "“notes” couldn't be opened.",
    );
  });

  it('speaks to the common filesystem codes', () => {
    expect(openFailureText(new FsError('not-found', 'ENOENT'), 'notes', null)).to.equal(
      "“notes” isn't there anymore. It may have been moved or deleted.",
    );
    expect(openFailureText(new FsError('permission-denied', 'EACCES'), 'notes', null)).to.equal(
      "DocBlocks doesn't have permission to open “notes”.",
    );
    expect(openFailureText(new FsError('io', 'EIO'), 'notes', null)).to.equal(
      "“notes” couldn't be opened. Try again.",
    );
  });
});
