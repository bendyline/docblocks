import { expect } from 'chai';

import { stepLabel, stepsSummary } from '../src/Ai/ask-activity.js';
import { diffRows } from '../src/Ai/ask-diff.js';

const lines = (count: number, prefix = 'line') =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);

describe('the rows of a proposed change', () => {
  it('are none when nothing changes', () => {
    expect(diffRows('a\nb\n', 'a\nb\n')).to.deep.equal([]);
  });

  it('show what is taken out and put in, with a little either side', () => {
    const before = lines(9).join('\n');
    const after = before.replace('line 5', 'LINE FIVE');
    expect(diffRows(before, after)).to.deep.equal([
      { kind: 'gap', lines: 2 },
      { kind: 'context', text: 'line 3' },
      { kind: 'context', text: 'line 4' },
      { kind: 'removed', text: 'line 5' },
      { kind: 'added', text: 'LINE FIVE' },
      { kind: 'context', text: 'line 6' },
      { kind: 'context', text: 'line 7' },
      { kind: 'gap', lines: 2 },
    ]);
  });

  it('mark the words that differ where a line is reworded', () => {
    const rows = diffRows(
      '- [ ] Format search results nicely\n',
      '- [x] Format search results nicely\n',
    )!;
    const removed = rows.find((row) => row.kind === 'removed');
    const added = rows.find((row) => row.kind === 'added');
    expect(removed).to.deep.equal({
      kind: 'removed',
      text: '- [ ] Format search results nicely',
      mark: [3, 4],
    });
    expect(added).to.deep.equal({
      kind: 'added',
      text: '- [x] Format search results nicely',
      mark: [3, 4],
    });
  });

  it('do not mark lines that share nothing, nor a change of line count', () => {
    const unrelated = diffRows('apples\n', 'Zebra crossing\n')!;
    expect(unrelated.every((row) => !('mark' in row))).to.equal(true);
    const grown = diffRows('one long line here\n', 'one long line here, and\nanother\n')!;
    expect(grown.every((row) => !('mark' in row))).to.equal(true);
  });

  it('never show a line both as context and as changed when two changes sit close', () => {
    const before = lines(8).join('\n');
    const after = before.replace('line 3', 'three').replace('line 5', 'five');
    const rows = diffRows(before, after)!;
    const texts = rows.flatMap((row) => (row.kind === 'gap' ? [] : [`${row.kind}:${row.text}`]));
    expect(texts).to.deep.equal([
      'context:line 1',
      'context:line 2',
      'removed:line 3',
      'added:three',
      'context:line 4',
      'removed:line 5',
      'added:five',
      'context:line 6',
      'context:line 7',
    ]);
  });

  it('leave the final newline out, and count what follows the last change', () => {
    expect(diffRows('a\nb\n', 'a\nc\n')).to.deep.equal([
      { kind: 'context', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'c' },
    ]);
    const rows = diffRows(lines(12).join('\n'), ['new', ...lines(12)].join('\n'))!;
    expect(rows[0]).to.deep.equal({ kind: 'added', text: 'new' });
    expect(rows[rows.length - 1]).to.deep.equal({ kind: 'gap', lines: 10 });
  });

  it('are not attempted for texts too different to compare line by line', () => {
    expect(diffRows(lines(3_000).join('\n'), lines(3_000, 'other').join('\n'))).to.equal(null);
  });
});

describe('what Ask says it did', () => {
  it('names the note and the lines read, when it was not the whole note', () => {
    const read = { kind: 'read' as const, path: 'Gezel Todo.md', title: 'Gezel Todo' };
    expect(stepLabel({ ...read, lineStart: 1, lineEnd: 40, totalLines: 40 })).to.equal(
      'Read Gezel Todo',
    );
    expect(stepLabel({ ...read, lineStart: 41, lineEnd: 80, totalLines: 200 })).to.equal(
      'Read Gezel Todo, lines 41–80 of 200',
    );
  });

  it('says what was searched for and how much was found', () => {
    expect(stepLabel({ kind: 'search', query: 'aphids', by: 'meaning', hits: 0 })).to.equal(
      'Searched your notes for “aphids” (nothing found)',
    );
    expect(stepLabel({ kind: 'search', query: 'aphids', by: 'words', hits: 3 })).to.equal(
      'Searched your notes for “aphids” (3 found)',
    );
  });

  it('sums a turn up by the notes read and the searches run', () => {
    const read = (path: string) => ({
      kind: 'read' as const,
      path,
      title: path,
      lineStart: 1,
      lineEnd: 2,
      totalLines: 2,
    });
    const search = { kind: 'search' as const, query: 'q', by: 'words' as const, hits: 1 };
    // The same note read twice is one note.
    expect(stepsSummary([search, read('A.md'), read('A.md'), read('B.md'), search])).to.equal(
      'Read 2 notes, searched 2 times',
    );
    expect(stepsSummary([{ kind: 'tasks' }])).to.equal('1 step');
  });

  it('says which catalog articles were read and what the catalogs were searched for', () => {
    const article = {
      kind: 'reference' as const,
      title: 'Yakima, Washington',
      catalog: 'Pacific Northwest',
      continued: false,
      more: true,
    };
    expect(stepLabel(article)).to.equal('Read Yakima, Washington in Pacific Northwest');
    expect(stepLabel({ ...article, continued: true })).to.equal(
      'Read Yakima, Washington in Pacific Northwest, further on',
    );
    const search = { kind: 'references' as const, query: 'Yakima War', hits: 4 };
    expect(stepLabel(search)).to.equal('Searched your catalogs for “Yakima War” (4 found)');
    // Two parts of one article are one article read.
    expect(stepsSummary([search, article, { ...article, continued: true }])).to.equal(
      'Read 1 article, searched once',
    );
  });

  it('says a step failed in words, never by its tool name', () => {
    expect(stepLabel({ kind: 'failed', tool: 'edit_note', message: 'no match' })).to.equal(
      'Could not change a note',
    );
    expect(stepLabel({ kind: 'failed', tool: 'something_new', message: 'x' })).to.equal(
      'Could not finish a step',
    );
  });
});
