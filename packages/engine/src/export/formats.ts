/**
 * The document formats DocBlocks exports to, what each file is called, and
 * its MIME type. Shared by the app's Export dialog and run, so a file is
 * named the same whichever path saves it. Imports nothing, so a toolbar can
 * use it without loading any exporter.
 */

export const EXPORT_FORMATS = ['docx', 'pdf', 'pptx', 'epub', 'md', 'html'] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportFormatFile {
  /** With its dot: `.docx`. */
  readonly extension: string;
  readonly mimeType: string;
}

export const EXPORT_FORMAT_FILES: Readonly<Record<ExportFormat, ExportFormatFile>> = {
  docx: {
    extension: '.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  pdf: { extension: '.pdf', mimeType: 'application/pdf' },
  pptx: {
    extension: '.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
  epub: { extension: '.epub', mimeType: 'application/epub+zip' },
  md: { extension: '.md', mimeType: 'text/markdown' },
  html: { extension: '.html', mimeType: 'text/html' },
};

/** How an HTML export is packaged; other formats ignore it. */
export interface HtmlPackaging {
  /** A ZIP of the page and its files rather than one self-contained page. */
  readonly bundle?: 'single' | 'zip';
  /** Also render every document the page links to (always a ZIP). */
  readonly includeLinkedDocs?: boolean;
  /** Name a single page `index.html`, ready for a static host. */
  readonly entryAsIndex?: boolean;
}

/**
 * The exported file's name: the document's path without its extension (or
 * `document` when it has none yet), then the format's extension. An HTML
 * export that carries files is a ZIP; a single page may be `index.html`.
 */
export function exportFileName(
  documentPath: string | null,
  format: ExportFormat,
  html: HtmlPackaging = {},
): string {
  const base = documentPath ? documentPath.replace(/^\//, '').replace(/\.[^.]+$/, '') : 'document';
  if (format === 'html') {
    if (html.includeLinkedDocs || html.bundle === 'zip') return `${base}.zip`;
    if (html.entryAsIndex) return 'index.html';
  }
  return base + EXPORT_FORMAT_FILES[format].extension;
}
