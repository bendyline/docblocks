/**
 * ExportDialog — modal for choosing export format and options.
 */

import { PdfPreview, type PdfPreviewSource } from './PdfPreview.js';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import type {
  ExportFormat,
  ExportOptions,
  ExportThemeSummary,
  HtmlBundle,
  HtmlStyle,
} from './export-options.js';
import { FORMAT_LABELS, exportThemeChoices, saveExportOptions } from './export-options.js';
import { loadTransformStyleSummaries, type ExportSummaryOption } from './transform-summaries.js';
import { ChipRadioGroup } from '../components/ChipRadioGroup.js';
import { Dialog } from '../components/Dialog.js';
import { OpenAfterSaveCheckbox, type OpenAfterSaveControl } from './OpenAfterSaveCheckbox.js';

export interface ExportDialogProps {
  pdfPreview?: PdfPreviewSource | undefined;
  previewInitially?: boolean;
  openView?: ((view: 'page' | 'slideshow') => void) | undefined;
  onSharePdf?: ((options: ExportOptions) => void) | undefined;
  documentHeading?: string | undefined;
  outputName?: (options: ExportOptions) => string;
  /** Initial options (pre-populated from last export). */
  initial: ExportOptions;
  /**
   * Themes the document defines in its own frontmatter. Listed ahead of the
   * built-ins so a document using one exports in the theme it previews in.
   */
  documentThemes?: readonly ExportThemeSummary[];
  /** Whether the export is currently running. */
  exporting: boolean;
  /**
   * What a running export is doing, when it is more than writing the file
   * ("Applying clip edits… 40%"). Shown on the Export button in place of
   * "Exporting...".
   */
  exportingLabel?: string | null;
  /**
   * Message from a failed export attempt. Rendered in the dialog, which
   * stays open so the user can adjust options and retry — a failure must
   * never look like a success.
   */
  error?: string | null;
  /** A way past the error, shown under it, such as saving a PDF with replacements. */
  errorAction?: ExportErrorAction | null;
  /** Optional host-provided destination path control. */
  destination?: ExportDestinationControl;
  /** Present only when the host can open saved exports. */
  openAfterSave?: OpenAfterSaveControl;
  /** Called when the user confirms the export. */
  onExport: (options: ExportOptions) => void;
  /** Called whenever the currently selected options change. */
  onOptionsChange?: (options: ExportOptions) => void;
  /** Host-aware label for the final save action. Defaults to "Export". */
  actionLabel?: (options: ExportOptions) => string;
  /** Called when the dialog is dismissed. */
  onClose: () => void;
}

export interface ExportErrorAction {
  label: string;
  onClick: () => void;
}

export interface ExportDestinationControl {
  value: string;
  /** Enables host-validated edits. Omit to render the destination as read-only. */
  onChange?: (value: string, options: ExportOptions) => void;
  onPick: (options: ExportOptions) => void | Promise<void>;
  hint?: string;
  /** A host-supplied validation error for the current destination value. */
  error?: string | null;
}

const FORMATS: ExportFormat[] = ['pdf', 'docx', 'pptx', 'epub', 'html', 'md'];

/** Short labels for the Format chip row. The fuller `FORMAT_LABELS` list
 *  is still used as a tooltip so users can confirm the file extension. */
const FORMAT_CHIP_LABELS: Record<ExportFormat, string> = {
  pdf: 'PDF',
  docx: 'Word',
  pptx: 'PowerPoint',
  epub: 'EPUB',
  html: 'HTML',
  md: 'Markdown',
};

const HTML_STYLE_CHIPS: { key: HtmlStyle; label: string; hint: string }[] = [
  {
    key: 'plain',
    label: 'Plain',
    hint: 'A lightweight static HTML document.',
  },
  {
    key: 'rendered',
    label: 'Rendered',
    hint: 'Renders via SquisqPlayer with themes and playback support.',
  },
];

const HTML_BUNDLE_CHIPS: { key: HtmlBundle; label: string; hint: string }[] = [
  {
    key: 'single',
    label: 'Single file',
    hint: 'One .html file with images embedded as base64 data URIs.',
  },
  {
    key: 'zip',
    label: 'ZIP archive',
    hint: 'A .zip with index.html plus separate image (and JS) files.',
  },
];

export function ExportDialog({
  initial,
  pdfPreview,
  previewInitially = false,
  openView,
  onSharePdf,
  documentHeading,
  outputName,
  documentThemes,
  exporting,
  exportingLabel,
  error,
  errorAction,
  destination,
  openAfterSave,
  onExport,
  onOptionsChange,
  actionLabel,
  onClose,
}: ExportDialogProps) {
  const [preview, setPreview] = useState(previewInitially);
  const [format, setFormat] = useState<ExportFormat>(initial.format);
  const [themeId, setThemeId] = useState(initial.themeId);
  const [transformStyle, setTransformStyle] = useState(initial.transformStyle);
  const [pageSize, setPageSize] = useState(initial.pageSize);
  const [htmlStyle, setHtmlStyle] = useState<HtmlStyle>(initial.htmlStyle);
  const [htmlBundle, setHtmlBundle] = useState<HtmlBundle>(initial.htmlBundle);
  const [includeLinkedDocs, setIncludeLinkedDocs] = useState<boolean>(initial.includeLinkedDocs);
  const [entryAsIndex, setEntryAsIndex] = useState<boolean>(initial.entryAsIndex);
  const [transforms, setTransforms] = useState<ExportSummaryOption[]>([]);
  const errorRef = useRef<HTMLParagraphElement>(null);

  // The error sits at the end of a body that scrolls on short windows, so a
  // refused export would otherwise explain itself out of sight.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const themes = useMemo(() => exportThemeChoices(documentThemes), [documentThemes]);

  // Both HTML styles honor themes now: rendered HTML through the
  // SquisqPlayer's theme system, plain HTML through squisq's
  // `markdownDocToPlainHtml` which emits theme-driven CSS variables
  // and Google Fonts links. Show the dropdown for any export format
  // whose pipeline actually applies the picked theme.
  const showTheme =
    format === 'docx' ||
    format === 'pdf' ||
    format === 'pptx' ||
    format === 'epub' ||
    format === 'html';
  const showTransform = format === 'pptx';
  const showPageSize = format === 'pdf';
  const showHtmlOptions = format === 'html';
  // Both HTML styles now have a recursive bundle: plain via
  // `markdownDocsToPlainHtmlBundle`, rendered via
  // `markdownDocsToHtmlBundle` (which rewrites Doc-tree links to
  // `.html` before SquisqPlayer serialization). So the option applies
  // to any HTML export.
  const showIncludeLinked = format === 'html';
  // Multi-doc output is inherently a directory tree, so when recursion
  // is on the Bundle row would only confuse — ZIP is the only valid
  // packaging. Hide the chip row and surface the implication in a hint.
  const showHtmlBundle = showHtmlOptions && !includeLinkedDocs;
  // `entryAsIndex` is only honored in pipelines where we control the
  // output filename ourselves:
  //   • single-file HTML downloads → renames `<doc>.html` → `index.html`
  //   • recursive bundles → passed through to squisq's bundle helpers
  // In the single-doc ZIP path, squisq's `docToHtmlZip` and our plain-
  // HTML zip writer always emit `index.html` inside the archive, so the
  // checkbox has no observable effect — hide it to avoid surfacing an
  // inert control.
  const showEntryAsIndex = showHtmlOptions && (htmlBundle === 'single' || includeLinkedDocs);

  useEffect(() => {
    if (!showTransform) return;
    let cancelled = false;

    loadTransformStyleSummaries()
      .then((nextTransforms) => {
        if (!cancelled) setTransforms(nextTransforms);
      })
      .catch(() => {
        if (!cancelled) setTransforms([]);
      });

    return () => {
      cancelled = true;
    };
  }, [showTransform]);

  const currentOptions = useMemo<ExportOptions>(
    () => ({
      format,
      themeId,
      transformStyle,
      pageSize,
      htmlStyle,
      htmlBundle,
      includeLinkedDocs: showIncludeLinked && includeLinkedDocs,
      entryAsIndex: showEntryAsIndex && entryAsIndex,
    }),
    [
      format,
      themeId,
      transformStyle,
      pageSize,
      htmlStyle,
      htmlBundle,
      includeLinkedDocs,
      entryAsIndex,
      showIncludeLinked,
      showEntryAsIndex,
    ],
  );

  useEffect(() => {
    onOptionsChange?.(currentOptions);
  }, [currentOptions, onOptionsChange]);

  const handleExport = useCallback(() => {
    if (destination?.error) return;
    saveExportOptions(currentOptions);
    onExport(currentOptions);
  }, [currentOptions, destination?.error, onExport]);

  return (
    <Dialog
      title="Export Document"
      onClose={onClose}
      className="db-export-dialog"
      footerClassName="db-export-footer"
      footer={
        <>
          {openAfterSave && <OpenAfterSaveCheckbox {...openAfterSave} disabled={exporting} />}
          {/* In the footer, not after the error: the footer never scrolls
              away, and repeating the primary action only refuses again. */}
          {error && errorAction && (
            <button
              type="button"
              className="db-export-btn db-export-btn--secondary"
              onClick={errorAction.onClick}
              disabled={exporting}
            >
              {errorAction.label}
            </button>
          )}
          <button
            type="button"
            className="db-export-btn db-export-btn--secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="db-export-btn db-export-btn--primary"
            onClick={handleExport}
            disabled={exporting || Boolean(destination?.error)}
          >
            {exporting
              ? (exportingLabel ?? 'Exporting...')
              : (actionLabel?.(currentOptions) ?? 'Export')}
          </button>
        </>
      }
    >
      {outputName && (
        <div className="db-export-identity">
          <strong>{outputName(currentOptions)}</strong>
          {documentHeading && <div>Heading · {documentHeading}</div>}
          {format === 'pdf' && pdfPreview && (
            <>
              <button
                type="button"
                className="db-page-link"
                aria-expanded={preview}
                onClick={() => setPreview(!preview)}
              >
                {preview ? 'Hide preview' : 'Preview PDF'}
              </button>
              {(onSharePdf || openView) && preview && (
                <div className="db-pdf-actions">
                  {onSharePdf && (
                    <button
                      type="button"
                      className="db-export-btn db-export-btn--secondary"
                      disabled={exporting}
                      onClick={() => onSharePdf(currentOptions)}
                    >
                      Share PDF
                    </button>
                  )}
                  {openView && (
                    <>
                      <button
                        className="db-page-link"
                        type="button"
                        disabled={exporting}
                        onClick={() => openView('page')}
                      >
                        Open print view
                      </button>
                      <button
                        className="db-page-link"
                        type="button"
                        disabled={exporting}
                        onClick={() => openView('slideshow')}
                      >
                        Present slides
                      </button>
                    </>
                  )}
                </div>
              )}
              {preview && <PdfPreview source={pdfPreview} options={currentOptions} />}
            </>
          )}
        </div>
      )}
      {/* Format — chip radio row for fast switching */}
      <div className="db-export-field">
        <span className="db-export-label">Format</span>
        <ChipRadioGroup
          name="Format"
          value={format}
          options={FORMATS.map((f) => ({
            key: f,
            label: FORMAT_CHIP_LABELS[f],
            title: FORMAT_LABELS[f],
          }))}
          onChange={setFormat}
        />
      </div>

      {destination && (
        <div className="db-export-field">
          <label className="db-export-label" htmlFor="db-export-path">
            Export to
          </label>
          <div className="db-export-path-row">
            <input
              id="db-export-path"
              className="db-export-path-input"
              value={destination.value}
              onChange={
                destination.onChange
                  ? (event) => destination.onChange?.(event.target.value, currentOptions)
                  : undefined
              }
              readOnly={!destination.onChange}
              disabled={exporting}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(destination.error)}
              aria-describedby={destination.error ? 'db-export-path-error' : undefined}
            />
            <button
              type="button"
              className="db-export-path-pick"
              onClick={() => void destination.onPick(currentOptions)}
              disabled={exporting}
              aria-label="Choose export location"
              title="Choose export location"
            >
              ...
            </button>
          </div>
          {destination.error && (
            <span
              id="db-export-path-error"
              className="db-export-hint db-export-hint--error"
              role="alert"
            >
              {destination.error}
            </span>
          )}
          {destination.hint && <span className="db-export-hint">{destination.hint}</span>}
        </div>
      )}

      {/* HTML style + bundle (HTML only) — also chip rows */}
      {showHtmlOptions && (
        <>
          <div className="db-export-field">
            <span className="db-export-label">Style</span>
            <ChipRadioGroup
              name="Style"
              value={htmlStyle}
              options={HTML_STYLE_CHIPS}
              onChange={setHtmlStyle}
            />
            <span className="db-export-hint">
              {HTML_STYLE_CHIPS.find((c) => c.key === htmlStyle)?.hint}
            </span>
          </div>
          {showHtmlBundle && (
            <div className="db-export-field">
              <span className="db-export-label">Bundle</span>
              <ChipRadioGroup
                name="Bundle"
                value={htmlBundle}
                options={HTML_BUNDLE_CHIPS}
                onChange={setHtmlBundle}
              />
              <span className="db-export-hint">
                {HTML_BUNDLE_CHIPS.find((c) => c.key === htmlBundle)?.hint}
              </span>
            </div>
          )}
          {showIncludeLinked && (
            <div className="db-export-field">
              <label className="db-export-checkbox">
                <input
                  type="checkbox"
                  checked={includeLinkedDocs}
                  onChange={(e) => setIncludeLinkedDocs(e.target.checked)}
                />
                <span>Include linked-to documents</span>
              </label>
              <span className="db-export-hint">
                {includeLinkedDocs
                  ? 'Follows relative .md links from this page and bundles every reachable document as its own .html in a ZIP. Cross-doc links rewrite from .md to .html.'
                  : 'Only this document is exported.'}
              </span>
            </div>
          )}
          {showEntryAsIndex && (
            <div className="db-export-field">
              <label className="db-export-checkbox">
                <input
                  type="checkbox"
                  checked={entryAsIndex}
                  onChange={(e) => setEntryAsIndex(e.target.checked)}
                />
                <span>Name entry page index.html</span>
              </label>
              <span className="db-export-hint">
                {entryAsIndex
                  ? includeLinkedDocs
                    ? 'Renames this page to index.html in the ZIP and rewrites any cross-doc links pointing back at it. Drops straight into a static-site host.'
                    : 'Downloads as index.html instead of the document name. Drops straight into a static-site host.'
                  : 'Exports under the document name.'}
              </span>
            </div>
          )}
        </>
      )}

      {/* Theme */}
      {showTheme && (
        <div className="db-export-field">
          <label className="db-export-label" htmlFor="db-export-theme">
            Theme
          </label>
          <select
            id="db-export-theme"
            className="db-export-select"
            value={themeId}
            onChange={(e) => setThemeId(e.target.value)}
          >
            {themes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <span className="db-export-hint">
            {themes.find((t) => t.id === themeId)?.description}
          </span>
        </div>
      )}

      {/* Transform (PPTX only) */}
      {showTransform && (
        <div className="db-export-field">
          <label className="db-export-label" htmlFor="db-export-transform">
            Transform
          </label>
          <select
            id="db-export-transform"
            className="db-export-select"
            value={transformStyle}
            onChange={(e) => setTransformStyle(e.target.value)}
          >
            <option value="">None</option>
            {transforms.length === 0 && transformStyle ? (
              <option value={transformStyle}>Loading...</option>
            ) : (
              transforms.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))
            )}
          </select>
          <span className="db-export-hint">
            {transformStyle
              ? transforms.find((t) => t.id === transformStyle)?.description
              : 'Use the document’s content and slide layouts without applying a transform.'}
          </span>
        </div>
      )}

      {/* Page size (PDF only) */}
      {showPageSize && (
        <div className="db-export-field">
          <label className="db-export-label" htmlFor="db-export-pagesize">
            Page Size
          </label>
          <select
            id="db-export-pagesize"
            className="db-export-select"
            value={pageSize}
            onChange={(e) => setPageSize(e.target.value as 'letter' | 'a4')}
          >
            <option value="letter">US Letter</option>
            <option value="a4">A4</option>
          </select>
        </div>
      )}

      <details className="db-export-more-formats">
        <summary>More formats and automation</summary>
        <p>
          Need spreadsheets, portable bundles, or batch exports?{' '}
          <a href="https://docblocks.com/cli/" target="_blank" rel="noopener noreferrer">
            Explore the DocBlocks CLI
          </a>
          .
        </p>
      </details>

      {error && (
        <p ref={errorRef} className="db-export-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
