import { expect } from 'chai';
import { useLatestCallback } from '../src/hooks/useLatestCallback.js';
import { renderHook } from './helpers/renderHook.js';

interface Props {
  readonly greeting: string;
  readonly name: string;
}

// Each hook below leaves `name` out of its dependencies on purpose: that is
// how a result outlives the render that made it, which is what is under test.
/* eslint-disable react-hooks/exhaustive-deps */
describe('useLatestCallback', () => {
  it('changes identity exactly when its dependencies change, as useCallback does', async () => {
    const hook = await renderHook(
      ({ greeting, name }: Props) => useLatestCallback(() => `${greeting}, ${name}`, [greeting]),
      { greeting: 'Hello', name: 'Ada' },
    );
    const first = hook.result.current;
    expect(first()).to.equal('Hello, Ada');

    await hook.rerender({ greeting: 'Hello', name: 'Grace' });
    expect(hook.result.current).to.equal(first);

    await hook.rerender({ greeting: 'Goodbye', name: 'Grace' });
    expect(hook.result.current).not.to.equal(first);
    expect(hook.result.current()).to.equal('Goodbye, Grace');
    await hook.unmount();
  });

  it('runs the newest callback from a result an earlier render handed out', async () => {
    const hook = await renderHook(
      ({ greeting, name }: Props) =>
        useLatestCallback(
          (punctuation: string) => `${greeting}, ${name}${punctuation}`,
          [greeting],
        ),
      { greeting: 'Hello', name: 'Ada' },
    );
    const early = hook.result.current;
    await hook.rerender({ greeting: 'Goodbye', name: 'Grace' });
    // useCallback's early result would still answer "Hello, Ada!".
    expect(early('!')).to.equal('Goodbye, Grace!');
    await hook.unmount();
  });

  it('is the callback of the render in progress when called during that render', async () => {
    const seen: string[] = [];
    const hook = await renderHook(
      ({ greeting, name }: Props) => {
        const describe = useLatestCallback(() => `${greeting}, ${name}`, [greeting]);
        seen.push(describe());
        return describe;
      },
      { greeting: 'Hello', name: 'Ada' },
    );
    await hook.rerender({ greeting: 'Hello', name: 'Grace' });
    expect(seen.at(-1)).to.equal('Hello, Grace');
    await hook.unmount();
  });
});
