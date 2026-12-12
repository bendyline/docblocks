/**
 * A workspace's most recently edited documents, as Home's workspace cards and
 * the shell's empty-workspace landing list them. Kept apart from Home's page
 * so the shell can show it without loading Home.
 */

import { fileTypeGlyph } from '../FileExplorer/entry-glyph.js';
import { TreeEntryIcon } from '../FileExplorer/TreeEntryIcon.js';
import type { DigestDocument } from './home-digest.js';
import { editedWhen } from './time-words.js';

/** Where a document sits in its workspace, for a line under its title. */
function folderOf(path: string): string {
  return path.split('/').slice(0, -1).join(' › ');
}

/** A document's title after its type's glyph, the one the file tree shows. */
export function DocumentName({ path, title }: { path: string; title: string }) {
  return (
    <>
      <TreeEntryIcon glyph={fileTypeGlyph(path)} />
      <span className="db-home-document-name">
        {title}
        {path.replace(/^\/+/, '').replace(/\.[^.]+$/, '') !== title && (
          <small className="db-home-document-path">{path.replace(/^\/+/, '')}</small>
        )}
      </span>
    </>
  );
}

/**
 * The same documents as two-line cards, for a page with room for them (a
 * workspace's landing): the title and when it was edited, then the file's
 * path, since a title often says nothing of the file it is in. Read in that
 * order too; the date only sits at the end of the first line.
 */
export function RecentDocumentCards({
  name,
  documents,
  onOpen,
}: {
  name: string;
  documents: readonly DigestDocument[];
  onOpen: (path: string) => void;
}) {
  const now = Date.now();
  return (
    <ul className="db-recent-cards" aria-label={`Recently edited in ${name}`}>
      {documents.map((document) => (
        <li key={document.path}>
          <button
            type="button"
            className="db-recent-card"
            title={`${document.title}\n${document.path}`}
            onClick={() => onOpen(document.path)}
          >
            <TreeEntryIcon glyph={fileTypeGlyph(document.path)} />
            <span className="db-recent-card-title">{document.title}</span>
            <span className="db-recent-card-path">{document.path}</span>
            <span className="db-recent-card-when">{editedWhen(document.lastModified, now)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A workspace's last-edited documents, one line each, a step quieter than its name. */
export function RecentlyEdited({
  name,
  documents,
  onOpen,
}: {
  name: string;
  documents: readonly DigestDocument[];
  onOpen: (path: string) => void;
}) {
  const now = Date.now();
  return (
    <ul
      className="db-home-recent db-home-elsewhere-recent"
      aria-label={`Recently edited in ${name}`}
    >
      {documents.map((document) => {
        const folder = folderOf(document.path);
        return (
          <li key={document.path} className="db-home-elsewhere-document">
            <button
              type="button"
              className="db-task-title db-home-document"
              title={document.title}
              onClick={() => onOpen(document.path)}
            >
              <DocumentName path={document.path} title={document.title} />
            </button>
            <span className="db-task-where db-home-elsewhere-meta">
              {folder && (
                <>
                  <span className="db-home-elsewhere-folder">{folder}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span className="db-home-elsewhere-when">
                {editedWhen(document.lastModified, now)}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
