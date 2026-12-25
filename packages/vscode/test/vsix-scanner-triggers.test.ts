import { expect } from 'chai';
import { findScannerTriggers } from '../../../scripts/check-vscode-package-contents.js';

/** Base64 of `bytes` followed by filler, long enough to count as an embedded payload. */
function embedded(bytes: readonly number[]): string {
  return Buffer.from([...bytes, ...new Array<number>(1_200).fill(7)]).toString('base64');
}

// Credential-shaped samples are assembled at run time so this file is not one.
const awsKeyId = ['AK', 'IA', 'Q2W3E4R5T6Y7U8I9'].join('');
const googleKey = ['AI', 'za', 'Sy', 'B'.repeat(33)].join('');

describe('VSIX scanner triggers', () => {
  it('passes ordinary bundled code, including base64 that is not an executable', () => {
    const fontData = embedded([0x77, 0x4f, 0x46, 0x32]); // woff2
    const source = `const label = "\\u202E escaped is fine";\nconst font = "data:font/woff2;base64,${fontData}";`;
    expect(findScannerTriggers(source)).to.deep.equal([]);
  });

  it('finds a literal text-direction control character', () => {
    const problems = findScannerTriggers(`const t = "a${String.fromCodePoint(0x202e)}b";`);
    expect(problems).to.have.length(1);
    expect(problems[0]).to.contain('U+202E');
  });

  it('finds zero-width characters', () => {
    expect(findScannerTriggers(`x${String.fromCodePoint(0x200b)}y`)[0]).to.contain('U+200B');
  });

  it('finds a WebAssembly module embedded as base64', () => {
    const wasm = embedded([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const problems = findScannerTriggers(`return decode("${wasm}");`);
    expect(problems).to.deep.equal(['a WebAssembly module embedded as base64 at offset 15']);
  });

  it('finds a Windows executable embedded as base64', () => {
    expect(findScannerTriggers(`"${embedded([0x4d, 0x5a, 0x90, 0x00])}"`)[0]).to.contain(
      'Windows executable',
    );
  });

  it('ignores short base64 strings whatever they start with', () => {
    const shortWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).toString('base64');
    expect(findScannerTriggers(`"${shortWasm}"`)).to.deep.equal([]);
  });

  it('finds credential shapes, including inside other base64', () => {
    expect(findScannerTriggers(`id="${awsKeyId}"`)[0]).to.contain('an AWS access key ID');
    expect(findScannerTriggers(`abc/${googleKey}+xyz`)[0]).to.contain('a Google API key');
  });
});
