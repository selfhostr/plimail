// The views of the attachment viewer, one per kind of content. Each draws what `load.ts` produced and nothing else:
// spreadsheets and slides are React text, documents go into a sandboxed frame, a PDF is drawn on a canvas.
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { t } from '../../../strings.ts';
import type { PDFDocumentProxy } from './pdf.ts';
import type { SheetTable } from './sheet.ts';
import s from './Viewer.module.css';

const z = (zoom: number) => ({ '--z': zoom }) as CSSProperties;

/** The width of an element, followed as it resizes. */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

export function PdfView({
  doc,
  page,
  zoom,
  name,
}: {
  doc: PDFDocumentProxy;
  page: number;
  zoom: number;
  name: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = useWidth(box);
  useEffect(() => {
    const el = canvas.current;
    if (!el || width === 0) return;
    box.current?.scrollTo({ top: 0, left: 0 });
    let task: { cancel: () => void } | null = null;
    let alive = true;
    void (async () => {
      try {
        const p = await doc.getPage(page + 1);
        if (!alive) return;
        // At 100 % the page is as wide as the stage allows (up to a comfortable reading size).
        const fit = Math.min((width - 80) / p.getViewport({ scale: 1 }).width, 1.6);
        const { drawPage } = await import('./pdf.ts');
        const r = drawPage(p, el, Math.max(fit, 0.2) * zoom);
        task = r;
        await r.promise;
      } catch {
        // A cancelled render (the page or the zoom changed) or a page that cannot be drawn: the canvas stays as is.
      }
    })();
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [doc, page, zoom, width]);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take the focus to scroll by keyboard.
    <section ref={box} className={s.scroll} aria-label={name} tabIndex={0}>
      <div className={s.center}>
        <canvas
          ref={canvas}
          className={s.canvas}
          role="img"
          aria-label={t.preview.pageOf(page + 1, doc.numPages)}
        />
      </div>
    </section>
  );
}

export function HtmlView({ srcDoc, zoom, name }: { srcDoc: string; zoom: number; name: string }) {
  return (
    <div className={s.scroll} style={{ display: 'flex' }}>
      {/* `sandbox=""`: no script, no same-origin, no popups, no forms. The document carries its own CSP too. */}
      <iframe
        className={s.frame}
        title={name}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        style={{ width: '840px', flexShrink: 0, zoom }}
      />
    </div>
  );
}

export function SheetView({
  sheets,
  index,
  zoom,
  onIndex,
}: {
  sheets: SheetTable[];
  index: number;
  zoom: number;
  onIndex: (i: number) => void;
}) {
  const sheet = sheets[index] as SheetTable;
  const shownCols = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);
  const notes = [
    sheet.totalRows > sheet.rows.length ? t.preview.truncatedRows(sheet.rows.length, sheet.totalRows) : '',
    sheet.totalCols > shownCols ? t.preview.truncatedCols(shownCols, sheet.totalCols) : '',
  ].filter(Boolean);
  return (
    <div className={s.column}>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take the focus to scroll by keyboard. */}
      <section className={s.scroll} aria-label={sheet.name} tabIndex={0} style={z(zoom)}>
        <div className={s.tableWrap}>
          {sheet.rows.length === 0 ? (
            <p className={s.empty}>{t.preview.emptySheet}</p>
          ) : (
            <table className={s.table}>
              <tbody>
                {sheet.rows.map((row, r) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the rows are fixed text, never reordered.
                  <tr key={r}>
                    <td className={s.rowNum}>{r + 1}</td>
                    {row.map((cell, c) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                      <td key={c} title={cell.length > 40 ? cell : undefined}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {notes.length ? <p className={s.notice}>{notes.join(' ')}</p> : null}
      {sheets.length > 1 ? (
        <div className={s.tabs} role="tablist" aria-label={t.preview.sheets}>
          {sheets.map((sh, i) => (
            <button
              key={sh.name}
              type="button"
              role="tab"
              aria-selected={i === index}
              tabIndex={i === index ? 0 : -1}
              className={s.tab}
              onClick={() => onIndex(i)}
            >
              {sh.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SlidesView({
  slides,
  page,
  zoom,
  name,
}: {
  slides: string[][];
  page: number;
  zoom: number;
  name: string;
}) {
  const lines = slides[page] ?? [];
  const [title, ...rest] = lines;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take the focus to scroll by keyboard.
    <section className={s.scroll} aria-label={name} tabIndex={0} style={z(zoom)}>
      <div className={s.center}>
        <section className={s.slide} aria-label={t.preview.slideOf(page + 1, slides.length)}>
          {title === undefined ? (
            <p className={s.empty}>{t.preview.noSlideText}</p>
          ) : (
            <>
              <h2>{title}</h2>
              {rest.map((p, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are fixed text.
                <p key={i}>{p}</p>
              ))}
            </>
          )}
        </section>
      </div>
    </section>
  );
}

export function TextView({ text, zoom, name }: { text: string; zoom: number; name: string }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take the focus to scroll by keyboard.
    <section className={s.scroll} aria-label={name} tabIndex={0} style={z(zoom)}>
      {text ? <pre className={s.text}>{text}</pre> : <p className={s.notice}>{t.preview.emptyFile}</p>}
    </section>
  );
}
