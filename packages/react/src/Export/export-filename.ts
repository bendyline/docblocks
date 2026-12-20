import { exportFileName } from '@bendyline/docblocks-engine/export/formats';
import type { ExportOptions } from './export-options.js';

/** The exported file's name, as every export path names it (the engine's rule). */
export function buildExportFilename(selectedFile: string | null, options: ExportOptions): string {
  return exportFileName(selectedFile, options.format, {
    bundle: options.htmlBundle,
    includeLinkedDocs: options.includeLinkedDocs,
    entryAsIndex: options.entryAsIndex,
  });
}
