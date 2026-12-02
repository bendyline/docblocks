import { expect } from 'chai';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ShellNav, type ShellNavItem, type ShellNavSearch } from '../src/Home/ShellNav.js';

// The root Mocha/tsx loader does not inherit the package's react-jsx setting.
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const HOME: ShellNavItem = { key: 'home', label: 'Home', icon: 'home', route: { kind: 'home' } };
const TASKS: ShellNavItem = {
  key: 'tasks',
  label: 'Tasks',
  icon: 'tasks',
  route: { kind: 'tasks' },
};

describe('ShellNav', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(items: readonly ShellNavItem[], search: ShellNavSearch | null) {
    await act(async () => {
      root.render(
        createElement(ShellNav, { items, current: null, onNavigate: () => undefined, search }),
      );
    });
  }

  const names = () =>
    [...container.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));

  it('puts Search right after Home, pressed while it shows', async () => {
    let toggles = 0;
    await render([HOME, TASKS], {
      showing: true,
      shortcut: 'Ctrl+Shift+F',
      onToggle: () => (toggles += 1),
    });
    expect(names()).to.deep.equal(['Home', 'Search', 'Tasks']);
    const search = container.querySelector<HTMLButtonElement>('button[aria-label="Search"]')!;
    expect(search.getAttribute('aria-pressed')).to.equal('true');
    expect(search.title).to.equal('Search (Ctrl+Shift+F)');
    await act(async () => search.click());
    expect(toggles).to.equal(1);
  });

  it('shows Search alone where there is no Home, and leaves it out when not offered', async () => {
    await render([], { showing: false, onToggle: () => undefined });
    expect(names()).to.deep.equal(['Search']);
    expect(container.querySelector('button')?.getAttribute('aria-pressed')).to.equal('false');

    await render([HOME, TASKS], null);
    expect(names()).to.deep.equal(['Home', 'Tasks']);
  });
});
