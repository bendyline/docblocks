import { forgetJotDraft, jotDraftKey, readDraft } from '../src/QuickJot/draft.js';
import { expect } from 'chai';
import { MemoryFileSystemProvider } from '@bendyline/docblocks/filesystem';
import {
  moveToRecovery,
  listDeleted,
  finishRecovery,
} from '../src/DocBlocksShell/recently-deleted.js';
import { importOutsideInDocument } from '../src/DocBlocksShell/outside-in-contract.js';
import { runExport } from '../src/Export/run-export.js';
import { DEFAULT_OPTIONS } from '../src/Export/export-options.js';
import { examples } from '../src/components/job-examples.js';
import { newDocumentMarkdown } from '../src/DocBlocksShell/new-document-templates.js';

describe('core workflows', function () {
  this.timeout(30000);
  it('forgets only the removed workspace’s jot, even when its ID is reused', () => {
    const first = jotDraftKey('first');
    const second = jotDraftKey('second');
    try {
      localStorage.setItem(first, 'original');
      localStorage.setItem(second, 'other');
      forgetJotDraft('first');
      expect(readDraft(first)).to.equal('');
      expect(readDraft(second)).to.equal('other');
    } finally {
      forgetJotDraft('first');
      forgetJotDraft('second');
    }
  });

  it('recovers a note and its media without overwriting a replacement', async () => {
    const fs = new MemoryFileSystemProvider('restore', 'Recovery');
    await fs.writeFile('Order.md', '# Orders');
    await fs.createDirectory('Order_files');
    await fs.writeFile('Order_files/description.txt', 'Photo of roses');
    await moveToRecovery(fs, 'Order.md', 'file');
    const items = await listDeleted(fs);
    expect(items.map((item) => item.path)).to.deep.equal(['Order.md']);
    expect(await fs.exists('Order_files')).to.equal(false);
    await fs.writeFile('Order.md', 'Another order');
    const restore = () => finishRecovery(fs, items[0]!, true);
    expect(
      await restore().then(
        () => false,
        () => true,
      ),
    ).to.equal(true);
    expect(await fs.readFile('Order.md')).to.equal('Another order');
    await fs.delete('Order.md');
    await restore();
    expect(await fs.readFile('Order.md')).to.equal('# Orders');
    expect(await fs.readFile('Order_files/description.txt')).to.equal('Photo of roses');
    expect(await listDeleted(fs)).to.deep.equal([]);
    await fs.v2.dispose();
  });
  it('purges only a selected recovery entry', async () => {
    const fs = new MemoryFileSystemProvider('purge', 'Purge');
    for (const name of ['One', 'Two']) {
      await fs.createDirectory(name);
      await fs.writeFile(name + '/Note.md', 'data');
      await moveToRecovery(fs, name, 'directory');
    }
    const items = await listDeleted(fs);
    await finishRecovery(fs, items[0]!, false);
    expect((await listDeleted(fs)).map((i) => i.path)).to.deep.equal([items[1]!.path]);
    await fs.v2.dispose();
  });
  for (const format of ['docx', 'pptx'] as const) {
    it(
      'keeps question numbers and both writing lines across ' + format + ' round trips',
      async () => {
        const lesson = examples.find((t) => t.id === 'lesson')!;
        let source = newDocumentMarkdown(lesson, lesson.name);
        for (let i = 0; i < 2; i++) {
          const outputs: Blob[] = [];
          await runExport(source, 'Handout.md', { ...DEFAULT_OPTIONS, format }, null, (blob) => {
            outputs.push(blob);
          });
          const data = await outputs[0]!.arrayBuffer();
          const doc = await importOutsideInDocument({ data, targetPath: 'Handout.' + format });
          source = doc.markdown;
          expect(source)
            .to.include('Question 1.')
            .and.include('Question 2.')
            .and.include('Draw your idea');
          expect(source.replace(/\\_/g, '_').match(/Answer _{10,}/g)).to.have.length(2);
        }
      },
    );
  }
});
