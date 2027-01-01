/**
 * Which diagrams each export format draws as pictures.
 *
 * Word, PDF, EPUB and PowerPoint cannot draw Mermaid, ASCII diagrams, file
 * trees, timelines, drawings, layouts or charts themselves, so the app
 * pictures them first (Squisq's `rasterizeDiagrams`, with a renderer that
 * needs a browser). A host with no renderer, such as the CLI, exports them as
 * their source text; `diagramsLeftAsSource` lists what that costs, so it can
 * say so instead of producing a different file in silence.
 */

import type { MarkdownDocument } from '@bendyline/squisq/markdown';
import {
  EXPORT_DIAGRAM_KINDS,
  findDiagrams,
  type ExportDiagram,
  type ExportDiagramKind,
} from '@bendyline/squisq-formats/diagrams';
import type { ExportFormat } from './formats.js';

export type { ExportDiagram, ExportDiagramKind };

export interface DiagramPolicy {
  /**
   * Diagram kinds the export replaces with a picture. Everything else stays
   * as it is: source text, or in PowerPoint native slide shapes.
   */
  readonly pictured: readonly ExportDiagramKind[];
  /**
   * SVG art, inline (an SVG island) or attached: `keep` leaves the vector
   * alone; `fallback` stores a PNG beside it for readers that cannot show SVG
   * (Word, PowerPoint); `picture` replaces it with the PNG (PDF draws no SVG).
   */
  readonly svg: 'keep' | 'fallback' | 'picture';
  /**
   * `slide`: drawn in the deck's theme on a transparent background, as the
   * slideshow draws them. `page`: in the page's theme, or for white paper.
   */
  readonly look: 'page' | 'slide';
}

/** Every kind but SVG: what a document format pictures. */
const DOCUMENT_DIAGRAMS: readonly ExportDiagramKind[] = EXPORT_DIAGRAM_KINDS.filter(
  (kind) => kind !== 'svg',
);

/**
 * Per format. A Web page is not listed as picturing anything: a rendered page
 * draws its diagrams with the player, and a plain page is prepared by
 * Squisq's plain-HTML preparation, which pictures them itself.
 */
export const DIAGRAM_POLICIES: Readonly<Record<ExportFormat, DiagramPolicy>> = {
  docx: { pictured: DOCUMENT_DIAGRAMS, svg: 'fallback', look: 'page' },
  pdf: { pictured: DOCUMENT_DIAGRAMS, svg: 'picture', look: 'page' },
  epub: { pictured: DOCUMENT_DIAGRAMS, svg: 'keep', look: 'page' },
  // Drawings, timelines, ASCII diagrams and charts become native shapes.
  pptx: { pictured: ['mermaid'], svg: 'fallback', look: 'slide' },
  html: { pictured: [], svg: 'keep', look: 'page' },
  md: { pictured: [], svg: 'keep', look: 'page' },
};

/**
 * The kinds to ask Squisq's `rasterizeDiagrams` to picture for `policy`: the
 * pictured kinds, plus SVG islands when the policy keeps or uses their PNG.
 */
export function rasterizedKinds(policy: DiagramPolicy): readonly ExportDiagramKind[] {
  return policy.svg === 'keep' ? policy.pictured : [...policy.pictured, 'svg'];
}

/**
 * The diagrams in `doc` that the app would draw as pictures for `format`, but
 * that an export with no renderer leaves as their source text. Empty when
 * nothing is lost. A format with an unknown id loses nothing.
 */
export function diagramsLeftAsSource(doc: MarkdownDocument, format: string): ExportDiagram[] {
  const policy = (DIAGRAM_POLICIES as Readonly<Record<string, DiagramPolicy | undefined>>)[format];
  if (!policy) return [];
  const pictured = new Set<ExportDiagramKind>(
    policy.svg === 'picture' ? [...policy.pictured, 'svg'] : policy.pictured,
  );
  if (pictured.size === 0) return [];
  return findDiagrams(doc).filter((diagram) => pictured.has(diagram.kind));
}
