import { expect } from 'chai';
import { fileManagerName } from '../src/FileExplorer/file-manager-name.js';

describe('fileManagerName', () => {
  it('names Finder on Apple platforms', () => {
    expect(fileManagerName('MacIntel')).to.equal('Finder');
    expect(fileManagerName('iPad')).to.equal('Finder');
  });

  it('names Explorer on Windows', () => {
    expect(fileManagerName('Win32')).to.equal('Explorer');
  });

  it('falls back to a generic name elsewhere', () => {
    expect(fileManagerName('Linux x86_64')).to.equal('your file manager');
    expect(fileManagerName('')).to.equal('your file manager');
  });
});
