import { expect } from 'chai';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorContextMenuProvider, EditorProvider } from '@bendyline/squisq-editor-react';
import { MemoryContentContainer } from '@bendyline/squisq/storage';
import type { MediaProvider } from '@bendyline/squisq/schemas';
import type {
  AiModelInfo,
  AiStatus,
  DocBlocksHostAiAPI,
  DocBlocksHostSpeechAPI,
  SpeechReadinessState,
} from '@bendyline/docblocks/host';

import { AiToolbarControl } from '../src/Ai/AiEditorAssistant.js';

// The root Mocha/tsx loader does not inherit the package's react-jsx setting.
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const LABEL = 'Auto-create presentation video…';

const MODEL: AiModelInfo = {
  id: 'm',
  label: 'Model',
  local: true,
  contextWindow: 32_768,
  isDefault: true,
};

function unused(): never {
  throw new Error('Not used by the AI actions menu');
}

const ai: DocBlocksHostAiAPI = {
  providerInstalled: unused,
  status: () =>
    Promise.resolve({
      kind: 'ready',
      provider: { mode: 'hosted' } as Extract<AiStatus, { kind: 'ready' }>['provider'],
      model: MODEL,
      activeRequests: 0,
    }),
  onStatus: () => () => undefined,
  getPreferences: unused,
  setPreferences: unused,
  connect: unused,
  disconnect: unused,
  models: unused,
  chat: unused,
};

function speech(tts: SpeechReadinessState): DocBlocksHostSpeechAPI {
  const readiness = { state: tts };
  return {
    status: () => Promise.resolve({ stt: readiness, tts: readiness }),
    onStatus: () => () => undefined,
    catalog: unused,
    installModel: unused,
    removeModel: unused,
    getPreferences: unused,
    setPreferences: unused,
    prepare: unused,
    synthesize: unused,
  };
}

const media: MediaProvider = {
  resolveUrl: () => Promise.resolve(''),
  addMedia: (name: string) => Promise.resolve(name),
  removeMedia: () => Promise.resolve(),
  listMedia: () => Promise.resolve([]),
  dispose: () => undefined,
} as unknown as MediaProvider;

async function waitFor(check: () => boolean, label: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for ${label}: ${document.body.textContent ?? ''}`);
}

function item(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
}

const trigger = () => document.body.querySelector<HTMLButtonElement>('[aria-label="AI actions"]');
const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]');

const mounted: { root: Root; host: HTMLElement }[] = [];

afterEach(async () => {
  for (const { root, host } of mounted.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
});

async function openMenu(options: {
  tts?: SpeechReadinessState;
  saved?: boolean;
  markdown?: string;
}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  const saved = options.saved !== false;
  await act(async () =>
    root.render(
      createElement(EditorProvider, {
        initialMarkdown: options.markdown ?? '# Notes\n\nSome text to present.\n',
        fileName: 'notes.md',
        ...(saved
          ? { mediaProvider: media, workspaceContainer: new MemoryContentContainer() }
          : {}),
        children: createElement(EditorContextMenuProvider, {
          rootRef: { current: host },
          children: createElement(AiToolbarControl, {
            ai,
            openPanel: null,
            onOpenPanel: () => undefined,
            ...(options.tts ? { autoVideo: { speech: speech(options.tts) } } : {}),
          }),
        }),
      }),
    ),
  );
  await waitFor(() => trigger() !== null, 'the AI actions button');
  await act(async () => trigger()?.click());
  await waitFor(() => menu() !== null, 'the AI actions menu');
  // The menu fills in once the host has answered.
  await waitFor(() => item('Review document…')?.disabled === false, 'AI to be ready');
}

describe('Auto-create presentation video in the AI menu', () => {
  it('is offered once a narration voice is downloaded', async () => {
    await openMenu({ tts: 'ready' });
    await waitFor(() => item(LABEL) !== undefined, 'the menu item');
    expect(item(LABEL)?.disabled).to.equal(false);
  });

  it('is not offered before a voice is downloaded, or on a host that cannot narrate', async () => {
    await openMenu({ tts: 'download-required' });
    expect(item(LABEL)).to.equal(undefined);
  });

  it('is not offered without narration at all', async () => {
    await openMenu({});
    expect(item(LABEL)).to.equal(undefined);
  });

  it('waits for a document saved in a folder, and says so', async () => {
    await openMenu({ tts: 'ready', saved: false });
    await waitFor(() => item(LABEL) !== undefined, 'the menu item');
    expect(item(LABEL)?.disabled).to.equal(true);
    expect(menu()?.textContent).to.contain('Save the document in a folder');
  });

  it('waits for text to present', async () => {
    await openMenu({ tts: 'ready', markdown: '' });
    await waitFor(() => item(LABEL) !== undefined, 'the menu item');
    expect(item(LABEL)?.disabled).to.equal(true);
  });
});
