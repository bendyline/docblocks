import { useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.js';

export function SharedCopyNotice({
  destinations,
  save,
}: {
  destinations: readonly { id: string; name: string }[];
  save: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [destination, setDestination] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const selected = destination || destinations[0]?.id;
  const copy = async () => {
    if (saving.current || !selected) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await save(selected);
      setOpen(false);
    } catch {
      setError(
        'Could not save the copy. Check for a file with the same name or try another destination.',
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="db-copy-notice">
      <span>Shared copy · Read only</span>
      <button type="button" className="db-git-primary-btn" onClick={() => setOpen(true)}>
        Save a copy to edit
      </button>
      {open && (
        <Dialog
          title="Save a copy"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
          footer={
            <>
              <button
                className="db-git-secondary-btn"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                className="db-git-primary-btn"
                disabled={busy || !selected}
                onClick={() => void copy()}
              >
                Save copy
              </button>
            </>
          }
        >
          <p>Your changes will stay in your copy. The sender keeps the original.</p>
          <label>
            Save in{' '}
            <select
              className="db-transient-move-select"
              value={selected ?? ''}
              disabled={busy}
              onChange={(event) => setDestination(event.target.value)}
            >
              {destinations.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          {!destinations.length && <p role="status">Open or create a workspace to save a copy.</p>}
          {error && <p role="alert">{error}</p>}
        </Dialog>
      )}
    </div>
  );
}
