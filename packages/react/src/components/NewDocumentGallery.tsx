/**
 * NewDocumentGallery — how every new document starts: pick a type from the
 * row of chips, then a starter from the gallery. A card creates the document
 * at once; it is named in the toolbar's title field after it opens, so this
 * dialog never asks for a name.
 *
 * It replaced a dialog that asked for a name and a type and then opened an
 * empty page, so starting anything but a blank document meant knowing what
 * to type.
 *
 * Every starter keeps its place whatever the type: one that does not suit
 * the type is dimmed rather than removed. Removing them shrank the centred
 * dialog, which moved the type chips out from under the pointer.
 */

import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChipRadioGroup } from './ChipRadioGroup.js';
import { JobStarters } from './JobStarters.js';
import { Dialog } from './Dialog.js';
import { newFileFormatHint, type NewFileFormat } from '../FileExplorer/new-file-formats.js';
import {
  NEW_DOCUMENT_TEMPLATES,
  NEW_FILE_FORMAT_CHOICES,
  templatesForFormat,
  type NewDocumentTemplate,
  type NewDocumentTemplateId,
} from '../DocBlocksShell/new-document-templates.js';

export interface NewDocumentGalleryChoice {
  template: NewDocumentTemplate;
  format: NewFileFormat;
}

export interface NewDocumentGalleryProps {
  /** Called exactly once with the choice, or `null` on cancel. */
  onSettle: (choice: NewDocumentGalleryChoice | null) => void;
  /** The type selected when the gallery opens. Defaults to Markdown. */
  initialFormat?: NewFileFormat;
  /** The folder the document goes in, when it is not the workspace's top level. */
  folder?: string | null;
  /**
   * Offer a "Tasks folder" starter, which sets up a new task list in the
   * folder instead of creating a document. Picking it ends the gallery in
   * place of `onSettle`. Absent where task lists cannot work.
   */
  onStartTasksFolder?: () => void;
  /**
   * Offer a "Voice note" starter, which opens the recorder; the note lands
   * in the Unfiled drawer. Picking it ends the gallery in place of
   * `onSettle`. Absent where voice notes cannot be recorded.
   */
  onStartVoiceNote?: () => void;
}

const MARKDOWN_HINT = 'A plain .md file that any app can open.';
/** Short enough for one line, so the dialog keeps its height on every type. */
const EXCEL_HINT = 'Each save updates the Excel workbook, which keeps only tables.';

export function NewDocumentGallery({
  onSettle,
  initialFormat = 'markdown',
  folder = null,
  onStartTasksFolder,
  onStartVoiceNote,
}: NewDocumentGalleryProps) {
  const [format, setFormat] = useState<NewFileFormat>(initialFormat);
  const firstCardRef = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const offered = useMemo(
    () => new Set(templatesForFormat(format).map((template) => template.id)),
    [format],
  );
  const hint = format === 'xlsx' ? EXCEL_HINT : (newFileFormatHint(format) ?? MARKDOWN_HINT);

  return (
    <Dialog
      title="New document"
      size="wide"
      onClose={() => onSettle(null)}
      initialFocusRef={firstCardRef}
      className="db-new-document-gallery"
      footer={
        <button type="button" className="db-git-secondary-btn" onClick={() => onSettle(null)}>
          Cancel
        </button>
      }
    >
      {folder && (
        <p className="db-new-document-gallery-folder">
          In <strong>{folder.replace(/^\/+/, '')}</strong>
        </p>
      )}
      <ul className="db-new-document-gallery-grid" aria-label="Start from">
        {NEW_DOCUMENT_TEMPLATES.map((template, index) => {
          const descriptionId = `${hintId}-${template.id}`;
          const available = offered.has(template.id);
          return (
            <li key={template.id}>
              <button
                ref={index === 0 ? firstCardRef : undefined}
                type="button"
                className="db-new-document-card"
                aria-label={template.label}
                // An unavailable card is described by the hint, which says why.
                aria-describedby={available ? descriptionId : `${descriptionId} ${hintId}`}
                disabled={!available}
                onClick={() => onSettle({ template, format })}
              >
                <TemplateThumbnail id={template.id} />
                <span className="db-new-document-card-label" aria-hidden="true">
                  {template.label}
                </span>
                <span id={descriptionId} className="db-new-document-card-description">
                  {template.description}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="db-new-document-gallery-type">
        <ChipRadioGroup
          name="Type"
          value={format}
          options={NEW_FILE_FORMAT_CHOICES}
          onChange={setFormat}
        />
        <p id={hintId} className="db-new-document-gallery-hint">
          {hint}
        </p>
      </div>
      <JobStarters
        disabled={format === 'xlsx'}
        create={(template) => onSettle({ template, format })}
      />
      {onStartTasksFolder && (
        <>
          {/* A folder, not a document: whatever the type, its tasks are Markdown notes. */}
          <h3 id={`${hintId}-folders`} className="db-new-document-gallery-heading">
            Or start a folder
          </h3>
          <ul className="db-new-document-gallery-grid" aria-labelledby={`${hintId}-folders`}>
            <li>
              <button
                type="button"
                className="db-new-document-card"
                aria-label="Tasks folder"
                aria-describedby={`${hintId}-tasks-folder`}
                onClick={onStartTasksFolder}
              >
                <TasksFolderThumbnail />
                <span className="db-new-document-card-label" aria-hidden="true">
                  Tasks folder
                </span>
                <span id={`${hintId}-tasks-folder`} className="db-new-document-card-description">
                  A task list: each task is a note, and finished ones move to Done.
                </span>
              </button>
            </li>
          </ul>
        </>
      )}
      {onStartVoiceNote && (
        <>
          {/* A recording, not a typed document: it always lands in Unfiled. */}
          <h3 id={`${hintId}-record`} className="db-new-document-gallery-heading">
            Or record
          </h3>
          <ul className="db-new-document-gallery-grid" aria-labelledby={`${hintId}-record`}>
            <li>
              <button
                type="button"
                className="db-new-document-card"
                aria-label="Voice note"
                aria-describedby={`${hintId}-voice-note`}
                onClick={onStartVoiceNote}
              >
                <VoiceNoteThumbnail />
                <span className="db-new-document-card-label" aria-hidden="true">
                  Voice note
                </span>
                <span id={`${hintId}-voice-note`} className="db-new-document-card-description">
                  Talk instead of typing. The note lands in Unfiled, ready to transcribe.
                </span>
              </button>
            </li>
          </ul>
        </>
      )}
    </Dialog>
  );
}

/* ── Thumbnails ────────────────────────────────────────────────────────── */

const ink = 'db-template-thumb-ink';
const accent = 'db-template-thumb-accent';

/** A text line on the page. */
function Line({ x = 20, y, width }: { x?: number; y: number; width: number }) {
  return <rect className={ink} x={x} y={y} width={width} height={2.5} rx={1.25} />;
}

/** The heading every document starts with. */
function Heading({ x = 20, y = 13, width = 34 }: { x?: number; y?: number; width?: number }) {
  return <rect className={accent} x={x} y={y} width={width} height={5} rx={1.5} />;
}

function Page({ children }: { children?: ReactNode }) {
  return (
    <>
      <rect className="db-template-thumb-page" x={12} y={4} width={72} height={64} rx={3} />
      {children}
    </>
  );
}

function thumbnailBody(id: NewDocumentTemplateId) {
  switch (id) {
    case 'blank':
      return (
        <Page>
          <Heading />
          <rect className={accent} x={20} y={23} width={1.2} height={6} />
        </Page>
      );
    case 'plan':
      return (
        <Page>
          <Heading />
          <Line y={23} width={52} />
          <Line y={28} width={40} />
          {[37, 45, 53].map((y) => (
            <g key={y}>
              <rect
                className="db-template-thumb-box"
                x={20}
                y={y - 1.5}
                width={5}
                height={5}
                rx={1}
              />
              <Line x={28} y={y} width={y === 45 ? 26 : 34} />
            </g>
          ))}
        </Page>
      );
    case 'report':
      return (
        <Page>
          <Heading />
          <Line y={23} width={52} />
          <Line y={28} width={44} />
          {[
            [22, 10],
            [32, 14],
            [42, 20],
            [52, 24],
          ].map(([x, height]) => (
            <rect
              key={x}
              className={accent}
              x={x}
              y={60 - height}
              width={7}
              height={height}
              rx={1}
            />
          ))}
          <rect className={ink} x={20} y={60} width={44} height={1.2} />
        </Page>
      );
    case 'meeting-notes':
      return (
        <Page>
          <Heading width={40} />
          {[25, 33, 41, 49, 57].map((y, i) => (
            <g key={y}>
              <circle className={accent} cx={22} cy={y + 1.25} r={1.6} />
              <Line x={27} y={y} width={[40, 30, 36, 26, 33][i]!} />
            </g>
          ))}
        </Page>
      );
    case 'lesson':
      return (
        <Page>
          <Heading />
          <Line y={23} width={50} />
          {[34, 44, 54].map((y, i) => (
            <g key={y}>
              <circle className={accent} cx={23} cy={y + 1.25} r={3.2} />
              <Line x={30} y={y} width={[30, 36, 24][i]!} />
            </g>
          ))}
        </Page>
      );
    case 'resume':
      return (
        <Page>
          <Heading x={31} width={34} />
          <Line x={30} y={22} width={36} />
          <rect className={ink} x={20} y={28} width={56} height={0.8} />
          <rect className={accent} x={20} y={33} width={16} height={3} rx={1} />
          <Line y={39} width={48} />
          <Line y={44} width={40} />
          <rect className={accent} x={20} y={51} width={16} height={3} rx={1} />
          <Line y={57} width={44} />
        </Page>
      );
    case 'presentation':
      return (
        <>
          <rect className="db-template-thumb-slide" x={6} y={12} width={84} height={48} rx={3} />
          <rect
            className="db-template-thumb-slide-title"
            x={24}
            y={28}
            width={48}
            height={6}
            rx={1.5}
          />
          <rect
            className="db-template-thumb-slide-text"
            x={32}
            y={39}
            width={32}
            height={2.5}
            rx={1.25}
          />
          <rect className="db-template-thumb-page" x={14} y={62} width={14} height={8} rx={1.5} />
          <rect className="db-template-thumb-page" x={31} y={62} width={14} height={8} rx={1.5} />
          <rect className="db-template-thumb-page" x={48} y={62} width={14} height={8} rx={1.5} />
        </>
      );
    case 'budget':
      return (
        <Page>
          <Heading width={26} />
          {[24, 31, 38, 45].map((y) => (
            <g key={y}>
              <rect className="db-template-thumb-cell" x={20} y={y} width={22} height={6} />
              <rect className="db-template-thumb-cell" x={42} y={y} width={12} height={6} />
            </g>
          ))}
          <circle className={ink} cx={66} cy={56} r={8} />
          <path className={accent} d="M66 56 L66 48 A8 8 0 0 1 73.6 58.5 Z" />
        </Page>
      );
  }
}

/** A tasks folder: a board of two buckets, Active with tasks to tick and Done. */
function TasksFolderThumbnail() {
  return (
    <svg className="db-template-thumb" viewBox="0 0 96 72" aria-hidden="true" focusable="false">
      <path
        className="db-template-thumb-page"
        d="M12 10 h22 l5 5 h45 a3 3 0 0 1 3 3 v47 a3 3 0 0 1 -3 3 h-72 a3 3 0 0 1 -3 -3 v-52 a3 3 0 0 1 3 -3 z"
      />
      <rect className={accent} x={18} y={22} width={20} height={4} rx={1.5} />
      {[32, 41, 50].map((y) => (
        <g key={y}>
          <rect className="db-template-thumb-box" x={18} y={y - 1.25} width={5} height={5} rx={1} />
          <Line x={26} y={y} width={y === 41 ? 14 : 18} />
        </g>
      ))}
      <rect className={ink} x={50} y={22} width={14} height={4} rx={1.5} />
      {[32, 41].map((y) => (
        <g key={y}>
          <rect className={accent} x={50} y={y - 1.25} width={5} height={5} rx={1} />
          <Line x={58} y={y} width={y === 32 ? 18 : 14} />
        </g>
      ))}
    </svg>
  );
}

/** A microphone beside the waveform of what it heard. */
function VoiceNoteThumbnail() {
  return (
    <svg className="db-template-thumb" viewBox="0 0 96 72" aria-hidden="true" focusable="false">
      <rect className="db-template-thumb-page" x={9} y={8} width={78} height={56} rx={3} />
      <rect className={accent} x={19} y={20} width={12} height={20} rx={6} />
      <path
        className="db-template-thumb-box"
        d="M15 34 a10 10 0 0 0 20 0 M25 44 v6 M19 50 h12"
        fill="none"
        strokeWidth={2.5}
        strokeLinecap="round"
      />
      {[6, 14, 22, 10, 18, 26, 12, 20, 8, 16].map((height, index) => (
        <rect
          key={index}
          className={index % 3 === 1 ? accent : ink}
          x={44 + index * 4}
          y={36 - height / 2}
          width={2.5}
          height={height}
          rx={1.25}
        />
      ))}
    </svg>
  );
}

/** A drawing of what the template holds; the card's label says it in words. */
function TemplateThumbnail({ id }: { id: NewDocumentTemplateId }) {
  return (
    <svg className="db-template-thumb" viewBox="0 0 96 72" aria-hidden="true" focusable="false">
      {thumbnailBody(id)}
    </svg>
  );
}
