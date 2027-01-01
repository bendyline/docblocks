import { expect } from 'chai';
import { exportHeading } from '../src/Export/export-heading.js';

describe('exportHeading', () => {
  it('leaves out the title tag, ids and formatting the author never reads', () => {
    expect(exportHeading('# Garden Club {[title subtitle="Order by Friday"]}\n\nHi.\n')).to.equal(
      'Garden Club',
    );
    expect(exportHeading('# Plan {#plan .wide}\n')).to.equal('Plan');
    expect(exportHeading('# The **big** [day](https://example.com)\n')).to.equal('The big day');
  });

  it('is the first top heading, wherever it is', () => {
    expect(
      exportHeading('---\ntitle: Report\n---\n\nIntro.\n\n## Sub\n\n# Main\n\n# Later\n'),
    ).to.equal('Main');
  });

  it('is absent without a top heading, or with an empty one', () => {
    expect(exportHeading('## Only a section\n')).to.equal(undefined);
    expect(exportHeading('# {[title]}\n')).to.equal(undefined);
    expect(exportHeading('')).to.equal(undefined);
  });
});
