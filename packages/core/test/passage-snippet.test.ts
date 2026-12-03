/**
 * Best matches quotes passages the live index chunked from Markdown; its
 * snippets carried the syntax (`## Present it {[content]}`, `**New File**`).
 * They are rebuilt from the document's rendered lines, the text literal
 * search shows, with the highlighted words found again.
 */
import { expect } from 'chai';
import { parseWorkspacePath } from '../src/filesystem/workspace-path.js';
import { analyzeDocumentBytes } from '../src/workspace-index/analyze.js';
import { readablePassageSnippet } from '../src/workspace-index/passage-snippet.js';
import type { SearchText } from '../src/workspace-index/search-text.js';

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

const WELCOME = [
  '# Welcome to DocBlocks', // 1
  '',
  'Some intro text about the editor.', // 3
  '',
  '## Présent it {[content]}', // 5
  '',
  'Open the **Slideshow** view to present. See [the guide](https://example.com/guide) for _more_.', // 7
  '',
  '- Click **New File** in the toolbar', // 9
  '- Pick a `template` to start', // 10
].join('\n');

async function renderedText(source: string): Promise<SearchText> {
  const path = parseWorkspacePath('Welcome.md');
  const analyzed = await analyzeDocumentBytes(
    { path, sourcePath: path, format: 'markdown', lastModified: '' },
    encode(source),
    { maxParseBytes: 1_000_000 },
  );
  return analyzed.text!;
}

/** A hit as the live index reports it: `marked` with «guillemets» round its highlighted words. */
function hit(marked: string, lineStart = 5, lineEnd = 10) {
  let snippet = '';
  const ranges: [number, number][] = [];
  for (const part of marked.split(/(«[^»]*»)/u)) {
    if (part.startsWith('«') && part.endsWith('»')) {
      ranges.push([snippet.length, snippet.length + part.length - 2]);
      snippet += part.slice(1, -1);
    } else snippet += part;
  }
  return { snippet, ranges, lineStart, lineEnd };
}

function highlighted(result: { snippet: string; ranges: readonly (readonly [number, number])[] }) {
  return result.ranges.map(([start, end]) => result.snippet.slice(start, end));
}

describe('readable passage snippets', () => {
  it('quotes the rendered line holding the matched words, without Markdown', async () => {
    const text = await renderedText(WELCOME);
    const result = readablePassageSnippet(
      hit(
        '…See [the guide](https://example.com/guide) for _more_.\n\n- Click **«New» «File»** in the toolbar\n- Pick a…',
      ),
      text,
    );
    expect(result.snippet).to.equal('Click New File in the toolbar');
    expect(highlighted(result)).to.deep.equal(['New', 'File']);
  });

  it('drops block tags and heading marks, matching words whatever their accents or case', async () => {
    const text = await renderedText(WELCOME);
    const result = readablePassageSnippet(hit('## «PRESENT» it {[content]}\n\nOpen the'), text);
    expect(result.snippet).to.equal('Présent it');
    expect(highlighted(result)).to.deep.equal(['Présent']);
  });

  it('prefers the line with the most different matched words', async () => {
    const text = await renderedText(WELCOME);
    const result = readablePassageSnippet(
      hit('«Slideshow»** view to «present»…\n\n- Click **New File**'),
      text,
    );
    expect(result.snippet).to.equal('Open the Slideshow view to present. See the guide for more.');
    expect(highlighted(result)).to.deep.equal(['Slideshow', 'present']);
  });

  it('opens the passage, past its heading, when nothing it shows was matched', async () => {
    const text = await renderedText(WELCOME);
    // Found by meaning, or by a word only a link's target holds.
    for (const found of [
      hit('## Présent it {[content]}\n\nOpen the'),
      hit('(https://«example».com/guide)'),
    ]) {
      const result = readablePassageSnippet(found, text);
      expect(result.snippet).to.equal(
        'Open the Slideshow view to present. See the guide for more. Click New File in the toolbar Pick a template to start',
      );
      expect(result.ranges).to.deep.equal([]);
    }
  });

  it('keeps the index snippet when there is no rendered text to use', async () => {
    const raw = hit('**«New» File**');
    expect(readablePassageSnippet(raw, null)).to.equal(raw);
    const text = await renderedText(WELCOME);
    const outside = { ...raw, lineStart: 40, lineEnd: 44 };
    expect(readablePassageSnippet(outside, text)).to.equal(outside);
  });

  it('trims a long line round its first match', async () => {
    const long = `${'Filler words here. '.repeat(20)}The **needle** sits late.`;
    const text = await renderedText(`# Long\n\n${long}`);
    const result = readablePassageSnippet(hit('**«needle»** sits late.', 3, 3), text);
    expect(result.snippet.startsWith('…')).to.equal(true);
    expect(result.snippet).to.include('The needle sits late.');
    expect(highlighted(result)).to.deep.equal(['needle']);
  });
});
