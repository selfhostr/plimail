// pdf.js, loaded only when a PDF is previewed. The worker is a file of this site (Vite bundles it and gives its
// URL), because the page's CSP allows scripts and workers from 'self' only. Scripting, forms and XFA stay off:
// the file is drawn, never run.
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export type { PDFDocumentProxy, PDFPageProxy };

GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfHandle = { doc: PDFDocumentProxy; destroy: () => void };

export async function openPdf(bytes: Uint8Array): Promise<PdfHandle> {
  // The worker takes ownership of the buffer it is given: it gets a copy.
  const task = getDocument({
    data: bytes.slice(),
    enableXfa: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
  });
  // A file pdf.js cannot read leaves its worker (a thread and a few MB of heap) running for good unless the task is destroyed.
  const doc = await task.promise.catch((err: unknown) => {
    void task.destroy().catch(() => {});
    throw err;
  });
  return { doc, destroy: () => void task.destroy().catch(() => {}) };
}

/** Draws a page at `scale` CSS pixels per PDF point, sharp on dense screens. */
export function drawPage(page: PDFPageProxy, canvas: HTMLCanvasElement, scale: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const viewport = page.getViewport({ scale: scale * dpr });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
  canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
  return page.render({ canvas, viewport });
}
