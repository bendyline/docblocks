import { expect } from 'chai';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';

import { retitleLinkedTitle, watchLinkedTitle } from '../src/DocBlocksShell/linked-title.js';

type WatchedEditor = Parameters<typeof watchLinkedTitle>[0];

/**
 * A document that is still only its `# Title` is called what its file is
 * called: renaming the file retitles it, and retitling it renames the file.
 * Once it has a body, neither follows the other.
 */
describe('a document that is only its title', () => {
  describe('takes a new name as its title', () => {
    let editor: Editor;

    function open(html: string): void {
      const element = document.createElement('div');
      document.body.append(element);
      editor = new Editor({ element, extensions: [StarterKit], content: html });
    }

    afterEach(() => {
      editor.destroy();
      document.body.replaceChildren();
    });

    function text(): string {
      return editor.getText({ blockSeparator: '|' });
    }

    it('retitles the lone heading, as nothing to undo', () => {
      open('<h1>Untitled</h1><p></p>');
      expect(retitleLinkedTitle(editor as unknown as WatchedEditor, 'Trip notes')).to.equal(true);
      expect(text()).to.equal('Trip notes|');
      expect(editor.can().undo()).to.equal(false);
    });

    it('lets go once the document has anything else', () => {
      open('<h1>Untitled</h1><p>The first line.</p>');
      expect(retitleLinkedTitle(editor as unknown as WatchedEditor, 'Trip notes')).to.equal(false);
      expect(text()).to.equal('Untitled|The first line.');
      editor.destroy();
      open('<h1>Untitled</h1><h2>Day one</h2>');
      expect(retitleLinkedTitle(editor as unknown as WatchedEditor, 'Trip notes')).to.equal(false);
    });

    it('needs a level-one title and a name to take', () => {
      open('<h2>Untitled</h2>');
      expect(retitleLinkedTitle(editor as unknown as WatchedEditor, 'Trip notes')).to.equal(false);
      editor.destroy();
      open('<h1>Untitled</h1>');
      expect(retitleLinkedTitle(editor as unknown as WatchedEditor, '   ')).to.equal(false);
      expect(retitleLinkedTitle(editor as unknown as WatchedEditor, 'Untitled')).to.equal(false);
      expect(text()).to.equal('Untitled');
    });

    it('takes the name as plain text', () => {
      open('<h1>Untitled</h1>');
      retitleLinkedTitle(editor as unknown as WatchedEditor, 'a*b_[c] <d> Learn C#');
      expect(text()).to.equal('a*b_[c] <d> Learn C#');
    });
  });

  describe('names its file after an edited title', () => {
    let editor: Editor;
    let reported: string[];
    let stop: () => void;

    function open(html: string): void {
      const element = document.createElement('div');
      document.body.append(element);
      editor = new Editor({ element, extensions: [StarterKit], content: html });
      reported = [];
      stop = watchLinkedTitle(editor as unknown as WatchedEditor, (title) => reported.push(title));
    }

    /** Select the title's text and type over it, as the person would. */
    function retitle(text: string): void {
      const title = editor.state.doc.firstChild!;
      editor.commands.setTextSelection({ from: 1, to: 1 + title.content.size });
      editor.commands.insertContent(text);
    }

    /** Where the empty line beneath the title starts. */
    function beneathTitle(): number {
      return editor.state.doc.firstChild!.nodeSize + 1;
    }

    afterEach(() => {
      stop();
      editor.destroy();
      document.body.replaceChildren();
    });

    it('reports the new title once Enter takes the caret out of it', () => {
      open('<h1>Untitled</h1>');
      editor.view.focus();
      retitle('Trip notes');
      // Still typing the title: renaming now would interrupt it.
      expect(reported).to.deep.equal([]);
      editor.commands.splitBlock();
      expect(reported).to.deep.equal(['Trip notes']);
    });

    it('reports it when the caret moves to the line beneath', () => {
      open('<h1>Untitled</h1><p></p>');
      editor.view.focus();
      retitle('Trip notes');
      editor.commands.setTextSelection(beneathTitle());
      expect(reported).to.deep.equal(['Trip notes']);
      // Back through it unchanged: nothing more to rename.
      editor.commands.setTextSelection(2);
      editor.commands.setTextSelection(beneathTitle());
      expect(reported).to.deep.equal(['Trip notes']);
    });

    it('renames nothing for a title only passed through', () => {
      open('<h1>Field notes</h1><p></p>');
      editor.view.focus();
      editor.commands.setTextSelection(beneathTitle());
      editor.commands.setTextSelection(3);
      editor.commands.setTextSelection(beneathTitle());
      expect(reported).to.deep.equal([]);
    });

    it('lets go once the document has a body', () => {
      open('<h1>Untitled</h1><p>The first line.</p>');
      editor.view.focus();
      retitle('Trip notes');
      editor.commands.setTextSelection(beneathTitle());
      expect(reported).to.deep.equal([]);
    });

    it('counts only moves the person made', () => {
      // Nothing has focus: the shell placing the caret, not the person.
      open('<h1>Untitled</h1><p></p>');
      retitle('Trip notes');
      editor.commands.setTextSelection(beneathTitle());
      expect(reported).to.deep.equal([]);
    });

    it('leaves an emptied title alone', () => {
      open('<h1>Untitled</h1><p></p>');
      editor.view.focus();
      editor.commands.setTextSelection({ from: 1, to: 9 });
      editor.commands.deleteSelection();
      editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize + 1);
      expect(reported).to.deep.equal([]);
    });
  });
});
