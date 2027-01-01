import { expect } from 'chai';
import { usePersistedPreference } from '../src/preferences/use-persisted-preference.js';
import { act, renderHook } from './helpers/renderHook.js';

describe('usePersistedPreference', () => {
  it('starts from the stored value and saves every change', async () => {
    const saved: string[] = [];
    let loads = 0;
    const load = () => {
      loads += 1;
      return 'dark';
    };
    const save = (value: string) => saved.push(value);
    const hook = await renderHook(() => usePersistedPreference(load, save), undefined);
    expect(hook.result.current[0]).to.equal('dark');
    const setter = hook.result.current[1];

    await act(async () => hook.result.current[1]('light'));
    expect(hook.result.current[0]).to.equal('light');
    expect(saved).to.deep.equal(['light']);

    await hook.rerender(undefined);
    // Loaded once, and the setter keeps its identity across renders.
    expect(loads).to.equal(1);
    expect(hook.result.current[1]).to.equal(setter);
    await hook.unmount();
  });
});
