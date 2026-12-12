import { expect } from 'chai';
import { noteOutline, readNote } from '../src/Ai/ask-read.js';

const TODO = [
  '---',
  'tags: [gezel]',
  '---',
  '# Gezel Todo',
  '',
  '- [ ] Format search results',
  '- [x] Rename `_files` with the note',
  '',
  '## Later',
  '',
  '```md',
  '# not a heading',
  '```',
  '',
  '### Ideas',
  '- [ ] Look in artifacts',
].join('\n');

describe('reading a note for the model', () => {
  it('shows the Markdown source with line numbers, checkboxes and frontmatter intact', () => {
    const read = readNote('Gezel Todo.md', TODO, { budgetCharacters: 4_000 });
    expect(read.text.split('\n')[0]).to.equal('Gezel Todo.md (16 lines)');
    expect(read.text).to.contain('2: tags: [gezel]');
    expect(read.text).to.contain('6: - [ ] Format search results');
    expect(read.text).to.contain('7: - [x] Rename `_files` with the note');
    expect(read).to.include({ lineStart: 1, lineEnd: 16, totalLines: 16, complete: true });
    expect(read.excerpt).to.equal(TODO);
    expect(read.text).to.not.contain('not shown');
  });

  it('stops at a whole line within the budget and says how to read on', () => {
    const long = Array.from({ length: 400 }, (_unused, index) => `- [ ] item ${index + 1}`).join(
      '\n',
    );
    const read = readNote('Long.md', long, { budgetCharacters: 1_200 });
    expect(read.text.length).to.be.at.most(1_200);
    expect(read.complete).to.equal(false);
    expect(read.lineStart).to.equal(1);
    expect(read.text.split('\n')[0]).to.equal(`Long.md, lines 1-${read.lineEnd} of 400`);
    expect(read.text).to.contain(`Read on with from_line=${read.lineEnd + 1}, or search_notes`);
    // The last line shown is whole.
    expect(read.text).to.contain(`${read.lineEnd}: - [ ] item ${read.lineEnd}\n`);
    expect(read.excerpt.split('\n')).to.have.length(read.lineEnd);
  });

  it('reads a requested range and names the sections outside it', () => {
    const read = readNote('Gezel Todo.md', TODO, {
      fromLine: 9,
      toLine: 10,
      budgetCharacters: 4_000,
    });
    expect(read.text.split('\n')[0]).to.equal('Gezel Todo.md, lines 9-10 of 16');
    expect(read.text).to.contain('9: ## Later');
    expect(read.text).to.contain('The note continues to line 16.');
    expect(read.text).to.contain('line 4 # Gezel Todo');
    expect(read.text).to.contain('line 15 ### Ideas');
    expect(read.text).to.not.contain('line 9 ## Later');
  });

  it('clamps a range to the note and reads an empty note as empty', () => {
    const past = readNote('Gezel Todo.md', TODO, { fromLine: 900, budgetCharacters: 4_000 });
    expect(past).to.include({ lineStart: 16, lineEnd: 16 });
    const backwards = readNote('Gezel Todo.md', TODO, {
      fromLine: 6,
      toLine: 2,
      budgetCharacters: 4_000,
    });
    expect(backwards).to.include({ lineStart: 6, lineEnd: 6 });
    expect(readNote('Empty.md', '', { budgetCharacters: 4_000 }).text).to.equal(
      'Empty.md is empty.',
    );
    expect(readNote('Blank.md', '\n', { budgetCharacters: 4_000 }).complete).to.equal(true);
  });

  it('always returns at least one line, however little room there is', () => {
    const read = readNote('Wide.md', `${'x'.repeat(5_000)}\nsecond`, { budgetCharacters: 300 });
    expect(read).to.include({ lineStart: 1, lineEnd: 1, complete: false });
    expect(read.text).to.contain('1: xxxx');
  });

  it('counts lines the same for Windows line endings', () => {
    const read = readNote('Win.md', 'one\r\ntwo\r\n', { budgetCharacters: 4_000 });
    expect(read.totalLines).to.equal(2);
    expect(read.text).to.contain('2: two');
    expect(read.text).to.not.contain('\r');
  });
});

describe('a note outline', () => {
  it('lists headings with their lines, skipping frontmatter and fenced code', () => {
    expect(noteOutline(TODO)).to.deep.equal([
      { level: 1, title: 'Gezel Todo', line: 4 },
      { level: 2, title: 'Later', line: 9 },
      { level: 3, title: 'Ideas', line: 15 },
    ]);
  });
});
