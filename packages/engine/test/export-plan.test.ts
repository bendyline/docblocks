import { expect } from 'chai';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import {
  DIAGRAM_POLICIES,
  EXPORT_FORMATS,
  EXPORT_FORMAT_FILES,
  diagramsLeftAsSource,
  documentThemeId,
  exportDialogThemeId,
  exportFileName,
  exporterThemeId,
  rasterizedKinds,
} from '../src/export/index.js';

describe('export planning', () => {
  describe('file names', () => {
    it('names the file after the document, with the format extension', () => {
      expect(exportFileName('/notes/plan.md', 'docx')).to.equal('notes/plan.docx');
      expect(exportFileName(null, 'pdf')).to.equal('document.pdf');
    });

    it('makes an HTML export that carries files a ZIP, and a single page index.html on request', () => {
      expect(exportFileName('plan.md', 'html', { bundle: 'zip' })).to.equal('plan.zip');
      expect(exportFileName('plan.md', 'html', { includeLinkedDocs: true })).to.equal('plan.zip');
      expect(exportFileName('plan.md', 'html', { entryAsIndex: true })).to.equal('index.html');
      expect(exportFileName('plan.md', 'html')).to.equal('plan.html');
    });

    it('lists every format with an extension and a MIME type', () => {
      for (const format of EXPORT_FORMATS) {
        expect(EXPORT_FORMAT_FILES[format].extension).to.match(/^\.[a-z]+$/);
        expect(EXPORT_FORMAT_FILES[format].mimeType).to.include('/');
      }
    });
  });

  describe('theme', () => {
    it("starts the dialog on the document's theme, else the workspace default, else Standard", () => {
      expect(exportDialogThemeId({ documentThemeId: 'dusk', workspaceThemeId: 'bold' })).to.equal(
        'dusk',
      );
      expect(exportDialogThemeId({ workspaceThemeId: 'bold' })).to.equal('bold');
      expect(exportDialogThemeId({})).to.equal('standard');
    });

    it('passes a chosen theme through, and Standard only over a themed document', () => {
      expect(exporterThemeId({ requested: 'documentary' })).to.equal('documentary');
      expect(exporterThemeId({ requested: 'standard' })).to.equal(undefined);
      expect(exporterThemeId({ requested: 'standard', documentThemeId: 'dusk' })).to.equal(
        'standard',
      );
    });

    it("leaves a themed document's own theme to the exporters, and gives the rest the workspace default", () => {
      expect(exporterThemeId({ documentThemeId: 'dusk', workspaceThemeId: 'bold' })).to.equal(
        undefined,
      );
      expect(exporterThemeId({ workspaceThemeId: 'bold' })).to.equal('bold');
      expect(exporterThemeId({})).to.equal(undefined);
    });

    it('reads the theme a document names, from its source or its parsed form', () => {
      const themed = '---\ntheme: dusk\n---\n\n# Notes';
      expect(documentThemeId(themed)).to.equal('dusk');
      expect(documentThemeId(parseMarkdown(themed))).to.equal('dusk');
      expect(documentThemeId('# Plain')).to.equal(undefined);
      expect(documentThemeId('---\ntitle: Notes\n---\n\n# Plain')).to.equal(undefined);
    });
  });

  describe('diagrams', () => {
    const DOC = parseMarkdown(
      [
        '# Plan',
        '',
        '```mermaid',
        'flowchart LR',
        '  A --> B',
        '```',
        '',
        '```svg',
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
        '```',
      ].join('\n'),
    );

    it('pictures every diagram for documents, Mermaid alone for slides, and nothing for pages', () => {
      expect(DIAGRAM_POLICIES.docx.pictured).to.include('mermaid').and.not.include('svg');
      expect(DIAGRAM_POLICIES.pptx.pictured).to.deep.equal(['mermaid']);
      expect(DIAGRAM_POLICIES.html.pictured).to.deep.equal([]);
      expect(rasterizedKinds(DIAGRAM_POLICIES.pdf)).to.include('svg');
      expect(rasterizedKinds(DIAGRAM_POLICIES.epub)).not.to.include('svg');
    });

    it('lists what an export with no renderer leaves as source text', () => {
      expect(diagramsLeftAsSource(DOC, 'docx').map((diagram) => diagram.kind)).to.deep.equal([
        'mermaid',
      ]);
      // PDF draws no SVG either, so the island is lost there too.
      expect(diagramsLeftAsSource(DOC, 'pdf').map((diagram) => diagram.kind)).to.have.members([
        'mermaid',
        'svg',
      ]);
      expect(diagramsLeftAsSource(DOC, 'html')).to.deep.equal([]);
      expect(diagramsLeftAsSource(DOC, 'png')).to.deep.equal([]);
    });
  });
});
