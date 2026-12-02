// The only place a message body is shown: the backend's render route in a sandboxed iframe (plan, "Mail
// rendering"). No scripts, no forms; `allow-same-origin` only lets this side measure the height, open links
// in a new tab and forward the list's shortcut keys.
import { buildPath, buildQuery } from '@plimail/client';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import s from './ReadingPane.module.css';

/**
 * `mail.renderBody` (D3), not in the contract yet: asked on issue #49. Replace with
 * `route('mail.renderBody').path` once it lands; the MSW fixture answers it meanwhile.
 */
export const RENDER_PATH = '/api/mail/messages/:id/render';

export const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

export type BodyTheme = 'dark' | 'light';

/** `remoteImages`: this view only, as `mail.getBody` takes it (the sender is not added to any list). */
export function renderUrl(id: string, theme: BodyTheme, remoteImages = false): string {
  return buildPath(RENDER_PATH, { id }) + buildQuery({ theme, remoteImages: remoteImages ? '1' : undefined });
}

const OPENABLE = /^(https?:|mailto:)/i;

/** Keyed by message, theme and images by its parent, so that a new body starts from a fresh frame. */
export function BodyFrame({
  id,
  theme,
  remoteImages = false,
  onReady,
}: {
  id: string;
  theme: BodyTheme;
  remoteImages?: boolean;
  /** The body has loaded and been measured (the print sheet waits for it). */
  onReady?: () => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanup.current?.(), []);

  const onLoad = () => {
    cleanup.current?.();
    cleanup.current = null;
    const doc = ref.current?.contentDocument;
    if (!doc?.documentElement) return;
    const measure = () => {
      const h = Math.max(doc.documentElement.getBoundingClientRect().height, doc.body?.scrollHeight ?? 0);
      setHeight(Math.ceil(h));
    };
    measure();
    onReady?.();
    const view = doc.defaultView;
    const observer = view && 'ResizeObserver' in view ? new view.ResizeObserver(measure) : null;
    observer?.observe(doc.documentElement);
    if (doc.body) observer?.observe(doc.body);

    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link) return;
      e.preventDefault();
      if (link.getAttribute('href')?.startsWith('#')) return;
      if (OPENABLE.test(link.href)) window.open(link.href, '_blank', 'noopener,noreferrer');
    };
    const onKey = (e: KeyboardEvent) => {
      const forwarded = new KeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        repeat: e.repeat,
        isComposing: e.isComposing,
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(forwarded);
      if (forwarded.defaultPrevented) e.preventDefault();
    };
    doc.addEventListener('click', onClick);
    doc.addEventListener('keydown', onKey);
    cleanup.current = () => {
      observer?.disconnect();
      doc.removeEventListener('click', onClick);
      doc.removeEventListener('keydown', onKey);
    };
  };

  return (
    <iframe
      ref={ref}
      className={s.frame}
      title={t.messages.bodyFrame}
      src={renderUrl(id, theme, remoteImages)}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      style={{ height }}
      onLoad={onLoad}
    />
  );
}
