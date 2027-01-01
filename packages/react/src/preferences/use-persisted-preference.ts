import { useCallback, useState } from 'react';

/**
 * A preference held in React state and written to its store whenever it
 * changes: `const [theme, setTheme] = usePersistedPreference(loadTheme, saveTheme)`.
 *
 * Each preference module in this folder owns its storage key, its parsing of
 * stored values and its default; this hook owns only the pairing, which the
 * shell used to repeat as `useState(loadX)` plus a `handleXChange` that set
 * the state and called `saveX`. Pass module-level `load`/`save` functions so
 * the returned setter keeps one identity for the component's life.
 */
export function usePersistedPreference<T>(
  load: () => T,
  save: (value: T) => void,
): readonly [T, (value: T) => void] {
  const [value, setValue] = useState<T>(load);
  const update = useCallback(
    (next: T) => {
      setValue(next);
      save(next);
    },
    [save],
  );
  return [value, update];
}
