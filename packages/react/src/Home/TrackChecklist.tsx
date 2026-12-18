import { useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.js';
import type { PageActions } from './page-actions.js';

export function TrackChecklist({
  source,
  path,
  actions,
  onClose,
  onCreated,
}: {
  source: string;
  path: string;
  actions: PageActions;
  onClose: () => void;
  onCreated: (path: string) => void;
}) {
  const choices = Array.from(
    source.matchAll(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[ \][ \t]+(.+)$/gm),
    (m) => m[1]!.trim(),
  ).filter(Boolean);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const track = async (title: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const created = await actions.addDescribedTask({ title, linkedDocument: path });
      if (created) {
        onCreated(created);
        return;
      }
      setFailed(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Track as task"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      {choices.length ? (
        <>
          <p>
            Choose an unchecked item. Its task will link back here. The original checklist stays
            separate.
          </p>
          {choices.map((title, i) => (
            <p key={i}>
              <button
                className="db-page-link"
                type="button"
                disabled={busy}
                onClick={() => void track(title)}
              >
                {title}
              </button>
            </p>
          ))}
        </>
      ) : (
        <p>Add an unchecked item to the document first.</p>
      )}
      {failed && <p role="alert">Could not create the task. Your checklist is unchanged.</p>}
    </Dialog>
  );
}
