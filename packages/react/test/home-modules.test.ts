/**
 * Home's Modules: which kind folders are offered across workspaces, the
 * section opens and closes as a whole and remembers it, and each card's
 * button adds its module.
 */
import { expect } from 'chai';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { HomeModules, type HomeModule } from '../src/Home/HomeModules.js';
import { folderModulesToOffer } from '../src/Home/module-offers.js';
import type { HomeDigest } from '../src/Home/home-digest.js';
import {
  loadHomeModulesCollapsed,
  saveHomeModulesCollapsed,
} from '../src/preferences/home-modules.js';

// The root Mocha/tsx loader does not inherit the package's react-jsx setting.
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const STORAGE_KEY = 'docblocks:homeModulesCollapsed';

function digest(kinds: HomeDigest['folders'][number]['kind'][]): HomeDigest {
  return {
    format: 1,
    workspaceId: 'other',
    madeAt: '2026-11-30T09:00:00.000Z',
    folders: kinds.map((kind) => ({ path: kind, kind })),
    items: [],
    dropped: 0,
  };
}

describe('Home modules', () => {
  afterEach(() => localStorage.removeItem(STORAGE_KEY));

  describe('folderModulesToOffer', () => {
    it('offers every kind folder no workspace has', () => {
      expect(folderModulesToOffer([], [])).to.deep.equal(['tasks', 'journal', 'unfiled']);
      expect(folderModulesToOffer(['journal', 'chats'], [])).to.deep.equal(['tasks', 'unfiled']);
    });

    it('leaves out a kind another workspace has', () => {
      expect(
        folderModulesToOffer(['journal'], [{ digest: digest(['tasks']) }, { digest: null }]),
      ).to.deep.equal(['unfiled']);
      expect(
        folderModulesToOffer([], [{ digest: digest(['tasks', 'journal', 'unfiled']) }]),
      ).to.deep.equal([]);
    });
  });

  describe('collapsed preference', () => {
    it('remembers a closed section, and nothing once it is open again', () => {
      expect(loadHomeModulesCollapsed()).to.equal(false);
      saveHomeModulesCollapsed(true);
      expect(localStorage.getItem(STORAGE_KEY)).to.equal('collapsed');
      expect(loadHomeModulesCollapsed()).to.equal(true);
      saveHomeModulesCollapsed(false);
      expect(localStorage.getItem(STORAGE_KEY)).to.equal(null);
    });

    it('reads anything else stored as open', () => {
      for (const stored of ['["journal"]', 'true', '1']) {
        localStorage.setItem(STORAGE_KEY, stored);
        expect(loadHomeModulesCollapsed(), stored).to.equal(false);
      }
    });
  });

  describe('HomeModules', () => {
    let container: HTMLElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
    });

    afterEach(async () => {
      await act(async () => root.unmount());
      container.remove();
    });

    async function render(modules: readonly HomeModule[]): Promise<void> {
      await act(async () => {
        root.render(createElement(HomeModules, { modules }));
      });
    }

    const sectionToggle = () => {
      const found = container.querySelector<HTMLButtonElement>('h2 button');
      if (!found) throw new Error('Modules heading button missing');
      return found;
    };
    const titles = () =>
      Array.from(container.querySelectorAll('.db-home-module-title'), (title) => title.textContent);
    /** A card's button, while the section is open. */
    const action = (name: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('.db-home-module button')).find(
        (button) => button.textContent === name && !button.closest('[hidden]'),
      ) ?? null;

    it('shows nothing when there is nothing to add', async () => {
      await render([]);
      expect(container.querySelector('section')).to.equal(null);
    });

    it('lists the cards in a fixed order, open, each adding its module', async () => {
      const added: string[] = [];
      await render(
        (['quick-jot', 'ai', 'unfiled', 'tasks'] as const).map((id) => ({
          id,
          onAdd: () => added.push(id),
        })),
      );
      expect(sectionToggle().textContent).to.equal('Modules4');
      expect(sectionToggle().getAttribute('aria-expanded')).to.equal('true');
      expect(titles()).to.deep.equal(['Tasks', 'Unfiled drawer', 'AI', 'Quick Jot']);
      // Only the section opens and closes; the cards' only buttons add modules.
      expect(container.querySelectorAll('.db-home-module button')).to.have.length(4);
      await act(async () => action('Add a tasks folder')?.click());
      await act(async () => action('Turn on AI')?.click());
      expect(added).to.deep.equal(['tasks', 'ai']);
    });

    it('closes and reopens the whole section, and remembers it', async () => {
      const modules: HomeModule[] = [
        { id: 'journal', onAdd: () => undefined },
        { id: 'dictation', onAdd: () => undefined },
      ];
      await render(modules);
      const body = document.getElementById(sectionToggle().getAttribute('aria-controls') ?? '');
      expect(body?.hidden).to.equal(false);

      await act(async () => sectionToggle().click());
      expect(sectionToggle().getAttribute('aria-expanded')).to.equal('false');
      expect(body?.hidden).to.equal(true);
      expect(action('Start a journal')).to.equal(null);
      expect(action('Set up dictation')).to.equal(null);
      expect(loadHomeModulesCollapsed()).to.equal(true);

      // A fresh Home starts closed, still saying how many wait.
      await act(async () => root.unmount());
      root = createRoot(container);
      await render(modules);
      expect(sectionToggle().getAttribute('aria-expanded')).to.equal('false');
      expect(sectionToggle().textContent).to.equal('Modules2');

      await act(async () => sectionToggle().click());
      expect(action('Start a journal')).to.not.equal(null);
      expect(localStorage.getItem(STORAGE_KEY)).to.equal(null);
    });
  });
});
