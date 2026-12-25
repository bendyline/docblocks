import { useEffect, useRef, useState } from 'react';
import type { FileSystemProvider } from '@bendyline/docblocks/filesystem';
import { Dialog } from '../components/Dialog.js';
import { listDeleted, finishRecovery, type DeletedItem } from './recently-deleted.js';

export function RecentlyDeletedDialog({
  provider,
  onClose,
  onRestored,
}: {
  provider: FileSystemProvider;
  onClose: () => void;
  onRestored: () => void;
}) {
  const [items, setItems] = useState<DeletedItem[] | null>(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    void listDeleted(provider).then(
      (rows) => {
        if (active) setItems(rows);
      },
      () => {
        if (active) setError('Could not read deleted items. Close and try again.');
      },
    );
    return () => {
      active = false;
    };
  }, [provider]);
  const finish = async (item: DeletedItem, restore: boolean) => {
    if (lock.current) return;
    setError('');
    if (!restore && confirm !== item.id) {
      setConfirm(item.id);
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      await finishRecovery(provider, item, restore);
      setItems((prev) => prev?.filter((row) => row.id !== item.id) ?? null);
      if (restore) onRestored();
    } catch {
      setError(
        restore
          ? 'Could not restore. Check for a file or media folder with the same name. Nothing will be overwritten.'
          : 'Could not delete. Reopen Recently deleted to check the item.',
      );
    } finally {
      lock.current = false;
      setBusy(false);
      setConfirm(null);
    }
  };
  return (
    <Dialog
      title="Recently deleted"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <p>
        Items stay in this browser workspace until you restore them, delete them permanently or
        clear browser data. Back up all workspaces includes these items. Use Restore backup to open
        a backup in a separate workspace.
      </p>
      {error && <p role="alert">{error}</p>}
      {!error && !items && <p role="status">Loading…</p>}
      {items?.length === 0 && <p>No deleted items.</p>}
      {items?.map((item) => (
        <section key={item.id} className="db-deleted-item" aria-label={item.path}>
          <strong>{item.path}</strong>
          <div>{new Date(Number(item.id.slice(0, 13))).toLocaleString()}</div>
          {confirm === item.id ? (
            <>
              <p>Delete this item and its contents permanently? This cannot be undone.</p>
              <button
                className="db-git-secondary-btn"
                disabled={busy}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </button>
              <button
                className="db-page-link db-page-link--danger"
                disabled={busy}
                onClick={() => void finish(item, false)}
              >
                Delete forever
              </button>
            </>
          ) : (
            <>
              <button
                className="db-page-link"
                disabled={busy}
                onClick={() => void finish(item, true)}
              >
                Restore
              </button>
              <button
                className="db-page-link db-page-link--danger"
                disabled={busy}
                onClick={() => void finish(item, false)}
              >
                Delete permanently…
              </button>
            </>
          )}
        </section>
      ))}
    </Dialog>
  );
}
