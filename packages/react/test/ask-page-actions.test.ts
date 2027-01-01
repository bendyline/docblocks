import { expect } from 'chai';
import type { PageWrites } from '@bendyline/docblocks-engine/ai/page-writes';
import { askActionsFor, askChangeTargetFor } from '../src/Ai/ask-page-actions.js';
import { workspaceCatalogId } from '../src/Ai/workspace-grounding.js';

function recordingPageWrites(): PageWrites & { readonly saved: string[] } {
  const saved: string[] = [];
  return {
    saved,
    editDocument: async () => null,
    saveNote: async (text, title) => {
      saved.push(`${title ?? ''}: ${text}`);
      return 'Unfiled/Plan.md';
    },
    fileTo: async () => null,
    addDescribedTask: async () => null,
    appendToJournal: async () => true,
  };
}

describe('Ask through the page actions', () => {
  it('carries out a suggestion through the page actions and opens what it created', async () => {
    const pageWrites = recordingPageWrites();
    const opened: string[] = [];
    const actions = askActionsFor(pageWrites, (path) => opened.push(path));

    const applied = await actions.run({ kind: 'create-note', title: 'Plan', markdown: 'Steps' });
    actions.open('Unfiled/Plan.md');

    expect(pageWrites.saved).to.deep.equal(['Plan: Steps']);
    expect(applied).to.deep.equal({ path: 'Unfiled/Plan.md' });
    expect(opened).to.deep.equal(['Unfiled/Plan.md']);
  });

  it('writes accepted changes only into the workspace they were proposed in', () => {
    const pageWrites = recordingPageWrites();

    expect(askChangeTargetFor(pageWrites, 'workspace-1')).to.deep.equal({
      workspace: workspaceCatalogId('workspace-1'),
      runner: pageWrites,
    });
    expect(askChangeTargetFor(null, 'workspace-1')).to.equal(undefined);
    expect(askChangeTargetFor(pageWrites, null)).to.equal(undefined);
  });
});
