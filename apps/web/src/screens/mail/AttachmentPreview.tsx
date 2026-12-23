// A look at an attachment without downloading it, full screen: images, PDFs, Word, spreadsheets, slides, text,
// Markdown and mails. The bytes come from `mail.getAttachment` and are read here, in the browser, by libraries
// that load only when a file of their kind opens. Nothing a file contains ever runs: documents are sanitized and
// shown in a frame with `sandbox=""` and its own CSP, spreadsheets and slides are plain text in React, a PDF is
// drawn on a canvas by pdf.js without scripting. SVG and HTML are never previewed (`previewKind`).
import { route } from '@plimail/client';
import {
  IconButton,
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconDownload,
  IconPlus,
} from '@plimail/ui';
import { useEffect, useEffectEvent, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { type Attachment, attachmentUrl, previewKind } from './attachmentFiles.ts';
import { fileSize } from './format.ts';
import s from './Preview.module.css';
import { type Loaded, loadPreview, MAX_PREVIEW_BYTES, type NonImageKind } from './preview/load.ts';
import v from './preview/Viewer.module.css';
import { HtmlView, PdfView, SheetView, SlidesView, TextView } from './preview/Views.tsx';
import { IconMinus, ZoomImage } from './ZoomImage.tsx';

export {
  type Attachment,
  attachmentUrl,
  inlineUrl,
  type PreviewKind,
  previewKind,
} from './attachmentFiles.ts';

export const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const ONE = ZOOMS.indexOf(1);

type State =
  | { status: 'loading' }
  | { status: 'ready'; loaded: Loaded }
  | { status: 'failed' }
  | { status: 'large' };

/** Reads the attachment and turns it into something to show; a PDF's document is released when the viewer leaves. */
/** Where a file comes from when it is not a mail's attachment (a file of the Messagerie): its address and its bytes. */
export type FileSource = { href: string; load: (signal: AbortSignal) => Promise<Uint8Array> };

function useLoaded(
  messageId: string,
  a: Attachment,
  kind: NonImageKind | null,
  source?: FileSource,
): State {
  const [state, setState] = useState<State>({ status: kind ? 'loading' : 'failed' });
  useEffect(() => {
    if (!kind) return;
    if (a.size > MAX_PREVIEW_BYTES) {
      setState({ status: 'large' });
      return;
    }
    const abort = new AbortController();
    let loaded: Loaded | null = null;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const data = source
          ? await source.load(abort.signal)
          : ((await api.call(
              route('mail.getAttachment'),
              { params: { id: messageId, part: a.part } },
              { signal: abort.signal },
            )) as Uint8Array);
        if (data.byteLength > MAX_PREVIEW_BYTES) {
          if (!abort.signal.aborted) setState({ status: 'large' });
          return;
        }
        loaded = await loadPreview(kind, data, {
          from: t.preview.emlFrom,
          to: t.preview.emlTo,
          cc: t.preview.emlCc,
          date: t.preview.emlDate,
          subject: t.preview.emlSubject,
          attachments: t.preview.emlAttachments,
        });
        if (abort.signal.aborted) {
          if (loaded.type === 'pdf') loaded.destroy();
          return;
        }
        setState({ status: 'ready', loaded });
      } catch {
        if (!abort.signal.aborted) setState({ status: 'failed' });
      }
    })();
    return () => {
      abort.abort();
      if (loaded?.type === 'pdf') loaded.destroy();
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: the source is a new object each render; its address names it
  }, [messageId, a.part, a.size, kind, source?.href]);
  return state;
}

const pagesOf = (l: Loaded): number =>
  l.type === 'pdf'
    ? l.doc.numPages
    : l.type === 'slides'
      ? l.slides.length
      : l.type === 'sheets'
        ? l.sheets.length
        : 1;

function Unavailable({
  title,
  text,
  href,
  name,
}: {
  title: string;
  text: string;
  href: string;
  name: string;
}) {
  return (
    <div className={v.state}>
      <h3 className={v.stateTitle}>{title}</h3>
      <p className={v.stateText}>{text}</p>
      <a className={s.download} href={href} download={name}>
        <IconDownload size="sm" />
        {t.preview.download}
      </a>
    </div>
  );
}

function Viewer({
  messageId,
  attachment,
  onClose,
  source,
}: {
  messageId: string;
  attachment: Attachment;
  onClose: () => void;
  source?: FileSource | undefined;
}) {
  const kind = previewKind(attachment);
  const href = source?.href ?? attachmentUrl(messageId, attachment.part);
  const state = useLoaded(messageId, attachment, kind === 'image' ? null : kind, source);
  const [page, setPage] = useState(0);
  const [zoomIx, setZoomIx] = useState(ONE);
  const zoom = ZOOMS[zoomIx] as number;
  const loaded = state.status === 'ready' ? state.loaded : null;
  const pages = loaded ? pagesOf(loaded) : 1;
  const paged = loaded?.type === 'pdf' || loaded?.type === 'slides';

  const go = (to: number) => setPage(Math.min(pages - 1, Math.max(0, to)));
  const zoomBy = (d: number) => setZoomIx((i) => Math.min(ZOOMS.length - 1, Math.max(0, i + d)));

  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if (kind === 'image' || !loaded || e.ctrlKey || e.metaKey || e.altKey) return;
    const onScroller = (e.target as HTMLElement).getAttribute('role') === 'region';
    let handled = true;
    if (e.key === '+' || e.key === '=') zoomBy(1);
    else if (e.key === '-' || e.key === '_') zoomBy(-1);
    else if (e.key === '0') setZoomIx(ONE);
    else if (paged || (loaded.type === 'sheets' && !onScroller)) {
      // A sheet's own scrolling keeps the arrow and page keys while its grid has the focus.
      if (e.key === 'ArrowRight' || e.key === 'PageDown') go(page + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(page - 1);
      else if (e.key === 'Home' && paged) go(0);
      else if (e.key === 'End' && paged) go(pages - 1);
      else handled = false;
    } else handled = false;
    if (handled) e.preventDefault();
  });
  // On the document, not the dialog: « Page précédente » turns disabled on the first page and the focus
  // falls to the body, where the keys must still page and zoom. The viewer is modal, so they are its own.
  useEffect(() => {
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const showPages = loaded?.type === 'pdf' || loaded?.type === 'slides';
  return (
    <Dialog className={s.dialog}>
      <header className={s.head}>
        <Heading slot="title" className={s.title}>
          {attachment.filename}
        </Heading>
        {attachment.size > 0 ? <span className={s.size}>{fileSize(attachment.size)}</span> : null}
        {loaded ? (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own border and legend to a toolbar.
          <div className={v.controls} role="group" aria-label={t.preview.viewerControls}>
            {showPages ? (
              <>
                <IconButton
                  aria-label={t.preview.prevPage}
                  icon={<IconChevronLeft />}
                  isDisabled={page === 0}
                  onPress={() => go(page - 1)}
                />
                <span className={v.pageLabel} aria-live="polite">
                  {loaded.type === 'slides'
                    ? t.preview.slideOf(page + 1, pages)
                    : t.preview.pageOf(page + 1, pages)}
                </span>
                <IconButton
                  aria-label={t.preview.nextPage}
                  icon={<IconChevronRight />}
                  isDisabled={page >= pages - 1}
                  onPress={() => go(page + 1)}
                />
                <span className={v.sep} aria-hidden="true" />
              </>
            ) : null}
            <IconButton
              aria-label={t.preview.zoomOut}
              icon={<IconMinus />}
              isDisabled={zoomIx === 0}
              onPress={() => zoomBy(-1)}
            />
            <button
              type="button"
              className={v.level}
              aria-label={t.preview.zoomLevel(Math.round(zoom * 100))}
              title={t.preview.zoomReset}
              onClick={() => setZoomIx(ONE)}
            >
              {Math.round(zoom * 100)} %
            </button>
            <IconButton
              aria-label={t.preview.zoomIn}
              icon={<IconPlus />}
              isDisabled={zoomIx === ZOOMS.length - 1}
              onPress={() => zoomBy(1)}
            />
          </div>
        ) : null}
        <a className={s.download} href={href} download={attachment.filename}>
          <IconDownload size="sm" />
          {t.preview.download}
        </a>
        <IconButton aria-label={t.messages.dismiss} icon={<IconClose />} onPress={onClose} />
      </header>
      <div className={s.stage} style={{ alignItems: 'stretch' }}>
        {kind === 'image' ? (
          <ZoomImage src={href} alt={attachment.filename} />
        ) : state.status === 'loading' ? (
          <div className={v.state} role="status">
            {t.preview.loading}
          </div>
        ) : state.status === 'failed' || state.status === 'large' ? (
          <Unavailable
            title={t.preview.unavailable}
            text={state.status === 'large' ? t.preview.tooLarge : t.preview.unavailableBody}
            href={href}
            name={attachment.filename}
          />
        ) : loaded?.type === 'pdf' ? (
          <PdfView doc={loaded.doc} page={page} zoom={zoom} name={attachment.filename} />
        ) : loaded?.type === 'html' ? (
          <HtmlView srcDoc={loaded.srcDoc} zoom={zoom} name={attachment.filename} />
        ) : loaded?.type === 'sheets' ? (
          <SheetView sheets={loaded.sheets} index={page} zoom={zoom} onIndex={go} />
        ) : loaded?.type === 'slides' ? (
          <SlidesView slides={loaded.slides} page={page} zoom={zoom} name={attachment.filename} />
        ) : loaded?.type === 'text' ? (
          <TextView text={loaded.text} zoom={zoom} name={attachment.filename} />
        ) : null}
      </div>
    </Dialog>
  );
}

export function AttachmentPreview({
  messageId,
  attachment,
  onClose,
  source,
}: {
  messageId: string;
  attachment: Attachment | null;
  onClose: () => void;
  /** Set for a file of the Messagerie: the viewer reads it from there, not from a mail. */
  source?: FileSource | undefined;
}) {
  return (
    <ModalOverlay
      className={v.overlay}
      isOpen={!!attachment}
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal className={v.modal}>
        {attachment ? (
          <Viewer
            key={`${messageId}/${attachment.part}`}
            messageId={messageId}
            attachment={attachment}
            onClose={onClose}
            source={source}
          />
        ) : null}
      </Modal>
    </ModalOverlay>
  );
}
