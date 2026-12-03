/**
 * Every saved chat opens with its `## You` role heading, which titled every
 * chat "You" in Home, Recent and search. A chat is named by its file (the
 * first question) unless it was given a title of its own.
 */
import { expect } from 'chai';
import { parseWorkspacePath } from '../src/filesystem/workspace-path.js';
import { appendChatSection, chatSection } from '../src/folders/index.js';
import { analyzeDocumentBytes } from '../src/workspace-index/analyze.js';
import { catalogEntryFromMarkdown } from '../src/workspace-settings/catalog.js';

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const CHAT_PATH = 'Chats/What did I decide about the hotel.md';

function identity(path: string) {
  return {
    path: parseWorkspacePath(path),
    sourcePath: parseWorkspacePath(path),
    format: 'markdown' as const,
    lastModified: '',
  };
}

async function titleOf(
  source: string,
  path = CHAT_PATH,
  maxParseBytes = 1_000_000,
): Promise<string> {
  const analyzed = await analyzeDocumentBytes(identity(path), encode(source), { maxParseBytes });
  return analyzed.record.title;
}

const CHAT = appendChatSection(
  chatSection('What did I decide about the hotel?', 'The Panama Hotel.'),
  chatSection('And the dates?', '## Dates\n\nThe 4th to the 9th.'),
);

describe('saved chat titles', () => {
  it('names a saved chat by its file, not its role heading', async () => {
    expect(await titleOf(CHAT)).to.equal('What did I decide about the hotel');
    const entry = await catalogEntryFromMarkdown(
      { path: parseWorkspacePath(CHAT_PATH), format: 'markdown' },
      CHAT,
    );
    expect(entry.title).to.equal('What did I decide about the hotel');
  });

  it('does the same for a chat too large to parse', async () => {
    expect(await titleOf(CHAT, CHAT_PATH, 16)).to.equal('What did I decide about the hotel');
  });

  it('keeps a title the person gave the chat', async () => {
    expect(await titleOf(`# Hotel planning\n\n${CHAT}`)).to.equal('Hotel planning');
    expect(await titleOf(`---\ntitle: Trip chat\n---\n${CHAT}`)).to.equal('Trip chat');
  });

  it('leaves a note that only has a "You" heading alone', async () => {
    const note = '## You\n\nA letter to my future self.\n\n## Later\n\nMore.\n';
    expect(await titleOf(note, 'Letters/Future.md')).to.equal('You');
    expect(await titleOf(note, 'Letters/Future.md', 16)).to.equal('You');
  });
});
