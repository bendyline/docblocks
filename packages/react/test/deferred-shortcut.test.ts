/**
 * useDeferredShortcut: a button for an action owned by a lazily loaded
 * control keeps a tap made before the control mounts, and runs it once.
 */
import { expect } from 'chai';
import { act } from 'react';
import { useDeferredShortcut } from '../src/DocBlocksShell/useDeferredShortcut.js';
import { renderHook } from './helpers/renderHook.js';

describe('useDeferredShortcut', () => {
  it('runs the action straight away once the control has attached it', async () => {
    const hook = await renderHook(({ scope }) => useDeferredShortcut(scope), { scope: 'a.md' });
    let runs = 0;
    hook.result.current.attach(() => runs++);
    hook.result.current.run();
    expect(runs).to.equal(1);
    await hook.unmount();
  });

  it('keeps a tap made before the control loads and runs it once on attach', async () => {
    const hook = await renderHook(({ scope }) => useDeferredShortcut(scope), { scope: 'a.md' });
    let runs = 0;
    hook.result.current.run();
    hook.result.current.run();
    expect(runs).to.equal(0);
    hook.result.current.attach(() => runs++);
    expect(runs).to.equal(1);
    // Re-attaching, as the control does when its action changes, does not
    // replay the tap.
    hook.result.current.attach(null);
    hook.result.current.attach(() => runs++);
    expect(runs).to.equal(1);
    await hook.unmount();
  });

  it('drops a kept tap when another document opens before the control loads', async () => {
    const hook = await renderHook(({ scope }) => useDeferredShortcut(scope), { scope: 'a.md' });
    let runs = 0;
    hook.result.current.run();
    await hook.rerender({ scope: 'b.md' });
    await act(async () => hook.result.current.attach(() => runs++));
    expect(runs).to.equal(0);
    await hook.unmount();
  });

  it('keeps the same handlers across renders', async () => {
    const hook = await renderHook(({ scope }) => useDeferredShortcut(scope), { scope: 'a.md' });
    const { attach, run } = hook.result.current;
    await hook.rerender({ scope: 'b.md' });
    expect(hook.result.current.attach).to.equal(attach);
    expect(hook.result.current.run).to.equal(run);
    await hook.unmount();
  });
});
