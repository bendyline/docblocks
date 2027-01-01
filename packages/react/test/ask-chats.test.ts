import { expect } from 'chai';
import { MemoryFileSystemProviderV2 } from '@bendyline/docblocks/filesystem/memory';
import { parseWorkspacePath, type FileSystemProvider } from '@bendyline/docblocks/filesystem';
import { readFolderSettings, type KindFolder } from '@bendyline/docblocks/folders';
import { parseWorkspacePassageUri, type AiChatKnowledge } from '@bendyline/docblocks/host';
import {
  acceptedChangeLine,
  chatTurnsFromMarkdown,
  recordAcceptedChange,
  saveChatTurn,
  type ChatStore,
} from '../src/Ai/ask-chats.js';
import type { StagedChange } from '@bendyline/docblocks-engine/ai/ask-changes';
import { chatDocumentPaths, listChats } from '@bendyline/docblocks-engine/ai/chat-folders';
import { createProviderTaskGateway } from '../src/Tasks/task-operations.js';
import { workspaceCatalogId } from '../src/Ai/workspace-grounding.js';
import type { AskTurn } from '@bendyline/docblocks-engine/ai/workspace-ask';

const p = parseWorkspacePath;
let sequence = 0;

async function workspace(files: Record<string, string> = {}) {
  const v2 = new MemoryFileSystemProviderV2(`chats-${++sequence}`, 'Chats');
  for (const [path, text] of Object.entries(files)) {
    await v2.writeFile(p(path), new TextEncoder().encode(text), { createParents: true });
  }
  const provider = { v2 } as unknown as FileSystemProvider;
  const store: ChatStore = {
    gateway: createProviderTaskGateway(provider),
    storage: v2,
    kindFolders: [],
  };
  const read = async (path: string) => {
    const file = await v2.readFile(p(path));
    return file ? new TextDecoder().decode(file.data) : null;
  };
  return { v2, store, read };
}

const used: AiChatKnowledge = {
  outcome: 'used',
  sources: [
    { catalogId: 'workspace', name: 'This workspace', titles: ['Rose bed'] },
    { catalogId: 'pnw', name: 'Pacific Northwest', titles: ['Aphid'] },
  ],
  evidence: [
    {
      title: 'Rose bed',
      catalogId: 'workspace',
      text: 'Aphids in May.',
      uri: 'knowledge://local/ws-x/garden/rose%20bed.md#line=3-9',
    },
    { title: 'Aphid', catalogId: 'pnw', text: 'Aphids are insects.' },
  ],
};

const turn = (overrides: Partial<AskTurn>): AskTurn => ({
  id: 1,
  question: 'When do aphids come?',
  answer: 'In May [1].',
  status: 'done',
  knowledge: null,
  facts: null,
  error: null,
  truncated: false,
  ...overrides,
});

describe('Ask chats saved as Markdown', () => {
  it('sets up a chats folder on the first answer and names the chat for its question', async () => {
    const { v2, store, read } = await workspace();
    const path = await saveChatTurn(store, null, turn({ question: 'hi', answer: 'Hello!' }));
    expect(path).to.equal('Chats/hi.md');
    expect(await read(path)).to.equal('## You\n\nhi\n\n## AI\n\nHello!\n');
    const settings = await readFolderSettings(v2, p('Chats'));
    expect(settings.settings?.kind).to.equal('chats');
  });

  it('leaves a folder of the same name alone and uses the next one', async () => {
    const { store } = await workspace({ 'Chats/mine.md': '# Mine\n' });
    expect(await saveChatTurn(store, null, turn({ question: 'hi', answer: 'Hello!' }))).to.equal(
      'Chats 2/hi.md',
    );
  });

  it('appends each exchange with linked footnotes, keeping what the person added', async () => {
    const { store, read } = await workspace();
    const first = await saveChatTurn(store, null, turn({ knowledge: used, answer: 'In May [1].' }));
    await store.gateway.rewrite(first, async (source) => `${source}\nMy own aside.\n`);
    const again = await saveChatTurn(
      store,
      first,
      turn({
        question: 'Are they insects?',
        answer: 'Yes [2], in your roses too [1].',
        knowledge: used,
      }),
    );
    expect(again).to.equal(first);
    const text = await read(first);
    expect(text).to.contain('My own aside.');
    // Labels never repeat within the file, and the note links relative to the chat.
    expect(text).to.contain(
      '[^source-1]: [Rose bed](../garden/rose%20bed.md), a note in this workspace.',
    );
    expect(text).to.contain('[^source-2]: Aphid, from the Pacific Northwest knowledge catalog.');
    expect(text).to.contain(
      '[^source-3]: [Rose bed](../garden/rose%20bed.md), a note in this workspace.',
    );

    // Read back: citations again, opening the same note.
    const turns = chatTurnsFromMarkdown(text!, first, 'w1')!;
    expect(turns.map((entry) => [entry.question, entry.answer])).to.deep.equal([
      // What the person wrote under an answer reads as part of it.
      ['When do aphids come?', 'In May [1].\n\nMy own aside.'],
      ['Are they insects?', 'Yes [1], in your roses too [2].'],
    ]);
    const evidence = turns[1]!.knowledge?.outcome === 'used' ? turns[1]!.knowledge.evidence : [];
    expect(evidence.map((entry) => entry.title)).to.deep.equal(['Aphid', 'Rose bed']);
    const note = parseWorkspacePassageUri(evidence[1]!.uri!);
    expect(note).to.deep.include({
      catalogId: workspaceCatalogId('w1'),
      path: 'garden/rose bed.md',
    });
    expect(turns[1]!.knowledge?.outcome === 'used' && turns[1]!.knowledge.sources).to.deep.equal([
      // A file keeps a catalog's name, not its id.
      { catalogId: 'Pacific Northwest', name: 'Pacific Northwest', titles: ['Aphid'] },
      { catalogId: 'workspace', name: 'This workspace', titles: ['Rose bed'] },
    ]);
  });

  it('starts a new chat when the one it was saving to is gone', async () => {
    const { store } = await workspace();
    const path = await saveChatTurn(store, 'Chats/Deleted.md', turn({ question: 'Again?' }));
    expect(path).to.equal('Chats/Again.md');
  });

  it('is not a chat to continue when the file holds no conversation', () => {
    expect(chatTurnsFromMarkdown('# Notes\n\nPlain.', 'Chats/Notes.md', 'w1')).to.equal(null);
  });

  it('lists chats newest first and leaves them out of AI passages', () => {
    const chats: KindFolder = {
      path: p('Chats'),
      settings: { version: 1, kind: 'chats' },
    } as KindFolder;
    const documents = [
      { path: p('Chats/Old.md'), lastModified: '2026-11-20T00:00:00.000Z' },
      { path: p('Chats/New.md'), lastModified: '2026-11-24T00:00:00.000Z' },
      { path: p('Notes/Chats.md'), lastModified: '2026-11-24T00:00:00.000Z' },
    ];
    expect(listChats(documents, [chats]).map((chat) => chat.title)).to.deep.equal(['New', 'Old']);
    expect([...chatDocumentPaths(documents, [chats])].sort()).to.deep.equal([
      'Chats/New.md',
      'Chats/Old.md',
    ]);
    expect(listChats(documents, [])).to.deep.equal([]);
  });
});

describe('Accepted changes noted in a saved chat', () => {
  const accepted = { id: 'c1', workspace: 'ws-x', turnId: 1, state: 'accepted' as const };

  it('links the note a change touched, relative to the chat', () => {
    const edit: StagedChange = {
      ...accepted,
      kind: 'edit',
      path: 'Projects/Gezel Todo.md',
      title: 'Gezel Todo',
      base: 'a',
      proposed: 'b',
      resultPath: 'Projects/Gezel Todo.md',
    };
    expect(acceptedChangeLine(edit, 'Chats/Clean up.md')).to.equal(
      'Accepted: changed [Gezel Todo](../Projects/Gezel%20Todo.md).',
    );
  });

  it('names a new note and a new task by the file they became', () => {
    const note: StagedChange = {
      ...accepted,
      kind: 'create-note',
      title: 'Garden',
      folder: 'Projects',
      markdown: '# Plan',
      // The name was taken, so it was numbered.
      resultPath: 'Projects/Garden (2).md',
    };
    expect(acceptedChangeLine(note, 'Chats/Plan.md')).to.equal(
      'Accepted: created [Garden (2)](../Projects/Garden%20(2).md).',
    );
    const task: StagedChange = {
      ...accepted,
      kind: 'task',
      title: 'Pay rent',
      resultPath: 'Tasks/Active/Pay rent.md',
    };
    expect(acceptedChangeLine(task, 'Chats/Plan.md')).to.equal(
      'Accepted: added the task [Pay rent](../Tasks/Active/Pay%20rent.md).',
    );
  });

  it('says where a note moved and that a journal line was added', () => {
    const move: StagedChange = {
      ...accepted,
      kind: 'move',
      path: 'Inbox/Idea.md',
      title: 'Idea',
      toFolder: 'Projects',
      mentions: 0,
      resultPath: 'Projects/Idea.md',
    };
    expect(acceptedChangeLine(move, 'Chats/Plan.md')).to.equal(
      'Accepted: moved [Idea](../Projects/Idea.md) to Projects.',
    );
    const journal: StagedChange = { ...accepted, kind: 'journal', text: 'Called the bank.' };
    expect(acceptedChangeLine(journal, 'Chats/Plan.md')).to.equal(
      'Accepted: added a line to today’s journal.',
    );
  });

  it('is written after the answer, and read back as part of it', async () => {
    const { store, read } = await workspace();
    const path = await saveChatTurn(
      store,
      null,
      turn({ question: 'Tidy my todo list', answer: 'I proposed a change.' }),
    );
    await recordAcceptedChange(store, path, {
      ...accepted,
      kind: 'edit',
      path: 'Todo.md',
      title: 'Todo',
      base: 'a',
      proposed: 'b',
      resultPath: 'Todo.md',
    });
    expect(await read(path)).to.equal(
      '## You\n\nTidy my todo list\n\n## AI\n\nI proposed a change.\n\nAccepted: changed [Todo](../Todo.md).\n',
    );
    const turns = chatTurnsFromMarkdown((await read(path))!, path, 'ws')!;
    expect(turns).to.have.length(1);
    expect(turns[0]!.answer).to.contain('Accepted: changed');
  });

  it('writes nothing when the chat file has gone', async () => {
    const { store, read } = await workspace();
    await recordAcceptedChange(store, 'Chats/Gone.md', {
      ...accepted,
      kind: 'journal',
      text: 'x',
    });
    expect(await read('Chats/Gone.md')).to.equal(null);
  });
});
