import { expect } from 'chai';
import { MemoryFileSystemProvider, parseWorkspacePath } from '@bendyline/docblocks/filesystem';
import {
  addLooseFileMediaToSession,
  copyTransientWorkspaceContents,
  copyWorkspaceContents,
  documentMediaPaths,
  removeCopiedEntries,
} from '../src/DocBlocksShell/transient-workspace-move.js';

describe('copyTransientWorkspaceContents', () => {
  it('copies the complete Markdown, media, and directory tree without changing the source', async () => {
    const source = new MemoryFileSystemProvider('temporary', 'Temporary document');
    const destination = new MemoryFileSystemProvider('workspace', 'My Documents');
    try {
      source.seedText('notes.md', '# Notes');
      await source.v2.writeFile(
        parseWorkspacePath('notes_files/image.png'),
        new Uint8Array([1, 2, 3, 4]),
        { mode: 'create', createParents: true },
      );
      await source.v2.createDirectory(parseWorkspacePath('empty'), { mode: 'create' });

      await copyTransientWorkspaceContents(source, destination);

      expect(await destination.readFile('notes.md')).to.equal('# Notes');
      const image = await destination.v2.readFile(parseWorkspacePath('notes_files/image.png'));
      expect(Array.from(new Uint8Array(image?.data ?? new ArrayBuffer(0)))).to.deep.equal([
        1, 2, 3, 4,
      ]);
      expect((await destination.v2.stat(parseWorkspacePath('empty')))?.kind).to.equal('directory');
      expect(await source.readFile('notes.md')).to.equal('# Notes');
      expect(await source.v2.stat(parseWorkspacePath('notes_files/image.png'))).not.to.equal(null);
    } finally {
      await source.v2.dispose();
      await destination.v2.dispose();
    }
  });

  it('rejects a destination collision before creating any companion content', async () => {
    const source = new MemoryFileSystemProvider('temporary-collision', 'Temporary document');
    const destination = new MemoryFileSystemProvider('workspace-collision', 'My Documents');
    try {
      source.seedText('notes.md', '# New notes');
      await source.v2.writeFile(parseWorkspacePath('notes_files/image.png'), new Uint8Array([9]), {
        mode: 'create',
        createParents: true,
      });
      destination.seedText('notes.md', '# Existing notes');

      let thrown: unknown;
      try {
        await copyTransientWorkspaceContents(source, destination);
      } catch (error: unknown) {
        thrown = error;
      }

      expect(thrown).to.be.instanceOf(Error);
      expect((thrown as Error).message).to.include('notes.md');
      expect(await destination.readFile('notes.md')).to.equal('# Existing notes');
      expect(await destination.v2.stat(parseWorkspacePath('notes_files'))).to.equal(null);
    } finally {
      await source.v2.dispose();
      await destination.v2.dispose();
    }
  });
});

describe('moving a workspace into a folder', () => {
  it('copies the whole tree, then removes the originals it copied', async () => {
    const source = new MemoryFileSystemProvider('local', 'On this device');
    const destination = new MemoryFileSystemProvider('folder', 'DocBlocks');
    try {
      source.seedText('Welcome.md', '# Welcome');
      await source.v2.writeFile(
        parseWorkspacePath('Trips/Kyoto.md'),
        new TextEncoder().encode('# Kyoto'),
        {
          mode: 'create',
          createParents: true,
        },
      );

      const copied = await copyWorkspaceContents(source, destination);
      expect(await removeCopiedEntries(source, copied)).to.equal(0);

      expect(await destination.readFile('Welcome.md')).to.equal('# Welcome');
      expect(await destination.readFile('Trips/Kyoto.md')).to.equal('# Kyoto');
      expect(await source.v2.stat(parseWorkspacePath('Welcome.md'))).to.equal(null);
      expect(await source.v2.stat(parseWorkspacePath('Trips'))).to.equal(null);
    } finally {
      await source.v2.dispose();
      await destination.v2.dispose();
    }
  });

  it('moves nothing, without failing, out of an empty workspace', async () => {
    const source = new MemoryFileSystemProvider('local-empty', 'On this device');
    const destination = new MemoryFileSystemProvider('folder-empty', 'DocBlocks');
    try {
      const copied = await copyWorkspaceContents(source, destination);
      expect(copied).to.deep.equal([]);
      expect(await removeCopiedEntries(source, copied)).to.equal(0);
    } finally {
      await source.v2.dispose();
      await destination.v2.dispose();
    }
  });

  it('keeps an original that changed after it was copied', async () => {
    const source = new MemoryFileSystemProvider('local-changed', 'On this device');
    const destination = new MemoryFileSystemProvider('folder-changed', 'DocBlocks');
    try {
      source.seedText('notes.md', '# Before');
      const copied = await copyWorkspaceContents(source, destination);
      await source.writeFile('notes.md', '# Edited during the move');

      expect(await removeCopiedEntries(source, copied)).to.equal(1);
      expect(await source.readFile('notes.md')).to.equal('# Edited during the move');
      expect(await destination.readFile('notes.md')).to.equal('# Before');
    } finally {
      await source.v2.dispose();
      await destination.v2.dispose();
    }
  });
});

describe('addLooseFileMediaToSession', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it('finds pictures and clips in the sidecar and beside the document, and nothing else', async () => {
    const markdown = [
      '{[audio src="Talk_files/audio/narration.webm" anchor=document]}',
      '',
      '# Talk',
      '',
      "![Home](<What's new_files/home.png>)",
      '',
      '![Local](shots/a%20b.png) ![Remote](https://example.com/c.png) ![Up](../d.png)',
      '',
      'See notes.txt and [a page](other.md).',
    ].join('\n');
    expect((await documentMediaPaths(markdown)).sort()).to.deep.equal(
      ['Talk_files/audio/narration.webm', "What's new_files/home.png", 'shots/a b.png'].sort(),
    );
  });

  it('copies the media a loose file shows from beside it into its session', async () => {
    const session = new MemoryFileSystemProvider('loose-session', 'Talk.md');
    const destination = new MemoryFileSystemProvider('loose-destination', 'My Documents');
    try {
      const markdown =
        '# Talk\n\n![Home](<Talk_files/home.png>)\n\n![Gone](Talk_files/missing.png)\n';
      session.seedText('Talk.md', markdown);
      // Narration recorded during the session is already in it and stays as it is.
      await session.v2.writeFile(
        parseWorkspacePath('Talk_files/audio/take.webm'),
        new Uint8Array([7]),
        {
          mode: 'create',
          createParents: true,
        },
      );
      const asked: string[] = [];
      const added = await addLooseFileMediaToSession(
        session,
        'Talk.md',
        `${markdown}{[audio src="Talk_files/audio/take.webm"]}\n`,
        async (path) => {
          asked.push(path);
          return path === 'Talk_files/home.png' ? PNG.slice().buffer : null;
        },
      );

      expect(added).to.deep.equal(['Talk_files/home.png']);
      expect(asked).to.not.include('Talk_files/audio/take.webm');
      await copyTransientWorkspaceContents(session, destination);
      const home = await destination.v2.readFile(parseWorkspacePath('Talk_files/home.png'));
      expect(Array.from(new Uint8Array(home?.data ?? new ArrayBuffer(0)))).to.deep.equal(
        Array.from(PNG),
      );
      const take = await destination.v2.readFile(parseWorkspacePath('Talk_files/audio/take.webm'));
      expect(Array.from(new Uint8Array(take?.data ?? new ArrayBuffer(0)))).to.deep.equal([7]);
      expect(await destination.v2.stat(parseWorkspacePath('Talk_files/missing.png'))).to.equal(
        null,
      );
    } finally {
      await session.v2.dispose();
      await destination.v2.dispose();
    }
  });

  it('copies narration already on disk with the timings it is played by', async () => {
    const session = new MemoryFileSystemProvider('loose-narrated', 'Talk.md');
    try {
      const markdown =
        '{[audio src="Talk_files/audio/narration.webm" anchor=document]}\n\n# Talk\n\nHello.\n';
      session.seedText('Talk.md', markdown);
      const beside: Record<string, number[]> = {
        'Talk_files/audio/narration.webm': [1, 2],
        'Talk_files/audio/narration.webm.timing.json': [123, 125],
      };
      const added = await addLooseFileMediaToSession(session, 'Talk.md', markdown, async (path) =>
        beside[path] ? new Uint8Array(beside[path]).buffer : null,
      );

      expect(added).to.deep.equal([
        'Talk_files/audio/narration.webm',
        'Talk_files/audio/narration.webm.timing.json',
      ]);
      const timing = await session.v2.readFile(
        parseWorkspacePath('Talk_files/audio/narration.webm.timing.json'),
      );
      expect(Array.from(new Uint8Array(timing?.data ?? new ArrayBuffer(0)))).to.deep.equal([
        123, 125,
      ]);
    } finally {
      await session.v2.dispose();
    }
  });

  it('treats a refused read as absence', async () => {
    const session = new MemoryFileSystemProvider('loose-refused', 'Talk.md');
    try {
      session.seedText('Talk.md', '![x](Talk_files/x.png)\n');
      const added = await addLooseFileMediaToSession(
        session,
        '/Talk.md',
        '![x](Talk_files/x.png)\n',
        () => Promise.reject(new Error('External resource parent changed after it was granted')),
      );
      expect(added).to.deep.equal([]);
    } finally {
      await session.v2.dispose();
    }
  });
});
