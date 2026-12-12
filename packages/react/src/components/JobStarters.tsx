import { examples } from './job-examples.js';
import {
  NEW_DOCUMENT_TEMPLATES,
  type NewDocumentTemplate,
} from '../DocBlocksShell/new-document-templates.js';
import { IMPORT_ACCEPT } from '../DocBlocksShell/import-file-types.js';
import { useRef, useState } from 'react';

export interface StartWork {
  create(template: NewDocumentTemplate): void;
  open(files: File[]): void;
}

export function JobStarters({
  create,
  open,
  compact = false,
  disabled = false,
}: {
  create: StartWork['create'];
  open?: StartWork['open'];
  disabled?: boolean;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const cards = (
    <>
      <div className="db-jobs-heading">Start with an editable example · Creates a new copy</div>
      <div className="db-jobs-list">
        {examples.map((example) => (
          <button
            type="button"
            key={example.id}
            disabled={disabled}
            aria-label={example.label}
            onClick={() => create(example)}
          >
            <strong>{example.label}</strong>
            <span>{example.description}</span>
          </button>
        ))}
      </div>
    </>
  );
  return (
    <div className="db-jobs">
      {!compact && cards}
      {open && (
        <div className="db-jobs-files">
          <button type="button" onClick={() => create(NEW_DOCUMENT_TEMPLATES[0]!)}>
            Blank document
          </button>
          <button type="button" onClick={() => picker.current?.click()}>
            Open a file
          </button>
          {compact && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              Examples
            </button>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            accept={IMPORT_ACCEPT}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (files.length) open(files);
            }}
          />
        </div>
      )}
      {compact && expanded && cards}
    </div>
  );
}
