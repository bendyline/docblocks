import { useState, useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ExportOptions } from './export-options.js';

export interface PdfPreviewSource {
  worker: string;
  generate: (options: ExportOptions) => Promise<Blob>;
}

/** Render a single bounded page of the actual export. No destination is opened. */
export function PdfPreview({
  source,
  options,
}: {
  source: PdfPreviewSource;
  options: ExportOptions;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { worker, generate } = source;
  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;
    setPdf(null);
    setPage(1);
    setFailed(false);
    void (async () => {
      const [api, blob] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        generate(options),
      ]);
      const data = await blob.arrayBuffer();
      if (cancelled) return;
      api.GlobalWorkerOptions.workerSrc = worker;
      const task = api.getDocument({ data, isEvalSupported: false });
      dispose = () => {
        void task.destroy().catch(() => undefined);
      };
      const doc = await task.promise;
      if (!cancelled) setPdf(doc);
    })().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [worker, generate, options]);
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    void pdf
      .getPage(page)
      .then(async (p) => {
        const el = canvas.current;
        if (cancelled || !el) return;
        const { width, height } = p.getViewport({ scale: 1 });
        const viewport = p.getViewport({ scale: 1440 / Math.max(width, height) });
        el.width = Math.ceil(viewport.width);
        el.height = Math.ceil(viewport.height);
        const ctx = el.getContext('2d');
        if (!ctx) throw new Error('No canvas');
        const render = p.render({ canvasContext: ctx, viewport });
        stop = () => render.cancel();
        await render.promise;
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [pdf, page]);
  if (failed)
    return <p role="alert">Preview unavailable. Check the export settings or try again.</p>;
  if (!pdf) return <p role="status">Preparing preview…</p>;
  return (
    <div className="db-pdf-preview">
      <div>
        <button
          type="button"
          className="db-page-link"
          disabled={page === 1}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </button>
        <span role="status">
          Page {page} of {pdf.numPages}
        </span>
        <button
          type="button"
          className="db-page-link"
          disabled={page >= pdf.numPages}
          onClick={() => setPage(page + 1)}
        >
          Next
        </button>
      </div>
      <canvas key={page} ref={canvas} aria-label={'PDF page ' + page} role="img" />
    </div>
  );
}
