import { expect } from 'chai';
import { act, createElement, StrictMode, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryFileSystemProviderV2 } from '@bendyline/docblocks/filesystem/memory';
import { parseWorkspacePath, type FileSystemProvider } from '@bendyline/docblocks/filesystem';
import {
  useHomeDigests,
  type HomeDigestSources,
  type HomeDigests,
  type WorkspaceSummary,
} from '../src/Home/useHomeDigests.js';

const encode = (text: string) => new TextEncoder().encode(text);

async function workspaceWith(id: string, files: Record<string, string>) {
  const v2 = new MemoryFileSystemProviderV2(id, id);
  for (const [path, text] of Object.entries(files)) {
    await v2.writeFile(parseWorkspacePath(path), encode(text), { createParents: true });
  }
  return { v2 } as unknown as FileSystemProvider;
}

type Props = Parameters<typeof useHomeDigests>[0];

/** The hook mounted as the shell mounts it, StrictMode included, with its latest result. */
async function mount(props: Props) {
  const result = { current: null as unknown as HomeDigests };
  function Host({ p }: { p: Props }): ReactElement | null {
    result.current = useHomeDigests(p);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const render = (p: Props) =>
    act(async () => root.render(createElement(StrictMode, null, createElement(Host, { p }))));
  await render(props);
  return { result, render, unmount: () => act(async () => root.unmount()) };
}

async function until(check: () => boolean, describe: () => unknown, ms = 5_000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error(`timed out at ${JSON.stringify(describe())}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

const brief = (summaries: readonly WorkspaceSummary[]) =>
  summaries.map(({ workspaceId, refreshing, problem, digest }) => ({
    workspaceId,
    refreshing,
    problem,
    recent: digest?.recent?.map((document) => document.title) ?? null,
  }));

describe('useHomeDigests', function () {
  this.timeout(15_000);

  it('reads every other workspace in the background, one never opened here included', async () => {
    const providers = new Map([
      ['docs', await workspaceWith('docs', { 'Guide.md': '# Guide\n' })],
      ['testdocs', await workspaceWith('testdocs', { 'Notes/plan.md': '# Plan\n' })],
    ]);
    const opened: string[] = [];
    const sources: HomeDigestSources = {
      listWorkspaces: async () => [
        { id: 'here', name: 'here' },
        { id: 'docs', name: 'docs' },
        { id: 'testdocs', name: 'testdocs' },
      ],
      openSilently: async (workspaceId) => {
        opened.push(workspaceId);
        return { provider: providers.get(workspaceId)!, release: async () => undefined };
      },
    };
    const hook = await mount({
      enabled: true,
      activeWorkspaceId: 'here',
      activeDigest: null,
      refreshOthers: true,
      sources,
    });
    try {
      const summaries = () => hook.result.current.summaries;
      await until(
        () => summaries().length === 2 && summaries().every((summary) => summary.digest),
        () => ({ summaries: brief(summaries()), opened }),
      );
      expect(brief(summaries())).to.deep.equal([
        { workspaceId: 'docs', refreshing: false, problem: null, recent: ['Guide'] },
        { workspaceId: 'testdocs', refreshing: false, problem: null, recent: ['Plan'] },
      ]);
      // Each is read once: starting a read no longer cancels it.
      expect(opened).to.deep.equal(['docs', 'testdocs']);
    } finally {
      await hook.unmount();
    }
  });

  it('says why a workspace could not be read, and reads it again when asked', async () => {
    const docs = await workspaceWith('docs', { 'Guide.md': '# Guide\n' });
    let allowed = false;
    let broken = true;
    const sources: HomeDigestSources = {
      listWorkspaces: async () => [
        { id: 'folder', name: 'folder' },
        { id: 'broken', name: 'broken' },
      ],
      openSilently: async (workspaceId) => {
        if (workspaceId === 'folder') {
          return allowed ? { provider: docs, release: async () => undefined } : null;
        }
        if (broken) throw new Error('gone');
        return { provider: docs, release: async () => undefined };
      },
    };
    const hook = await mount({
      enabled: true,
      activeWorkspaceId: 'here',
      activeDigest: null,
      refreshOthers: true,
      sources,
    });
    try {
      const summaries = () => hook.result.current.summaries;
      await until(
        () => summaries().length === 2 && summaries().every((summary) => summary.problem),
        () => brief(summaries()),
      );
      expect(brief(summaries())).to.deep.equal([
        { workspaceId: 'folder', refreshing: false, problem: 'needs-permission', recent: null },
        { workspaceId: 'broken', refreshing: false, problem: 'unreadable', recent: null },
      ]);

      allowed = true;
      broken = false;
      await act(async () => {
        hook.result.current.refresh('folder');
        hook.result.current.refresh('broken');
      });
      await until(
        () => summaries().every((summary) => summary.digest && !summary.problem),
        () => brief(summaries()),
      );
      expect(brief(summaries()).map((summary) => summary.recent)).to.deep.equal([
        ['Guide'],
        ['Guide'],
      ]);
    } finally {
      await hook.unmount();
    }
  });

  it('stops a read when no page shows other workspaces, and reads it in full later', async () => {
    const docs = await workspaceWith('docs', { 'Guide.md': '# Guide\n' });
    let opens = 0;
    let release: (() => void) | null = null;
    const sources: HomeDigestSources = {
      listWorkspaces: async () => [{ id: 'docs', name: 'docs' }],
      openSilently: async () => {
        opens += 1;
        // The first open waits until the page has gone.
        if (opens === 1) await new Promise<void>((resolve) => (release = resolve));
        return { provider: docs, release: async () => undefined };
      },
    };
    const props: Props = {
      enabled: true,
      activeWorkspaceId: 'here',
      activeDigest: null,
      refreshOthers: true,
      sources,
    };
    const hook = await mount(props);
    try {
      const summaries = () => hook.result.current.summaries;
      await until(
        () => summaries()[0]?.refreshing === true,
        () => brief(summaries()),
      );
      await hook.render({ ...props, refreshOthers: false });
      expect(summaries()[0]?.refreshing).to.equal(false);
      await act(async () => release?.());
      expect(summaries()[0]?.digest).to.equal(null);

      await hook.render({ ...props, refreshOthers: true });
      await until(
        () => summaries()[0]?.digest !== null,
        () => brief(summaries()),
      );
      expect(summaries()[0]?.digest?.recent?.map((document) => document.title)).to.deep.equal([
        'Guide',
      ]);
    } finally {
      await hook.unmount();
    }
  });
});
