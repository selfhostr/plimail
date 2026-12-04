// The only place a message body is shown: the backend's render route in a sandboxed iframe (plan, "Mail
// rendering"). No scripts, no forms; `allow-same-origin` only lets this side measure the height, open links
// in a new tab and forward the list's shortcut keys.
import { buildPath, buildQuery, route } from '@plimail/client';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import { openMailto } from '../compose/mailto.ts';
import s from './ReadingPane.module.css';
import { analyzeLink, type LinkInfo } from './safety/links.ts';

export const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

export type BodyTheme = 'dark' | 'light';

/** `remoteImages`: this view only, as `mail.getBody` takes it (the sender is not added to any list). */
export function renderUrl(id: string, theme: BodyTheme, remoteImages = false): string {
  return (
    buildPath(route('mail.renderBody').path, { id }) +
    buildQuery({ theme, remoteImages: remoteImages ? '1' : undefined })
  );
}

export function openLink(link: LinkInfo) {
  window.open(link.href, '_blank', 'noopener,noreferrer');
}

/** The link under an event, read from its href and its text (or its image's alt) only. */
function linkAt(target: EventTarget | null): { a: HTMLAnchorElement; info: LinkInfo | null } | null {
  const a = (target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!a) return null;
  const text = a.textContent?.trim() || a.querySelector('img[alt]')?.getAttribute('alt') || '';
  return { a, info: analyzeLink(a.href, text) };
}

/** Keyed by message, theme and images by its parent, so that a new body starts from a fresh frame. */
export function BodyFrame({
  id,
  theme,
  remoteImages = false,
  onReady,
  onLinkHover,
  onLinkOpen = openLink,
}: {
  id: string;
  theme: BodyTheme;
  remoteImages?: boolean;
  /** The body has loaded and been measured (the print sheet waits for it). */
  onReady?: () => void;
  /** The link under the pointer or the focus, null when it leaves: its real domain is shown. */
  onLinkHover?: (link: LinkInfo | null) => void;
  /** A web or mail link was clicked; the default opens it in a new tab, cut from this page. */
  onLinkOpen?: (link: LinkInfo) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  // Clicks reach the body only once its listeners are on (a slow image can hold `load` back for seconds).
  const [armed, setArmed] = useState(false);
  const armedDoc = useRef<Document | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const measureRef = useRef<(() => void) | null>(null);
  // The frame's listeners outlive a render: they call the latest callbacks.
  const callbacks = useRef({ onLinkHover, onLinkOpen });
  callbacks.current = { onLinkHover, onLinkOpen };

  /** Puts the listeners on the frame's document, once per document, as soon as it exists. */
  const arm = (doc: Document) => {
    if (armedDoc.current === doc) return;
    cleanup.current?.();
    cleanup.current = null;
    armedDoc.current = doc;
    const measure = () => {
      const root = doc.documentElement;
      if (!root) return;
      const h = Math.max(root.getBoundingClientRect().height, doc.body?.scrollHeight ?? 0);
      setHeight(Math.ceil(h));
    };
    measureRef.current = measure;

    const onClick = (e: MouseEvent) => {
      const link = linkAt(e.target);
      if (!link) return;
      e.preventDefault();
      if (link.a.getAttribute('href')?.startsWith('#')) return;
      // A mailto: link opens Écrire with its fields, not the system's mail app.
      if (openMailto(link.a.href)) return;
      if (link.info) callbacks.current.onLinkOpen(link.info);
    };
    const onOver = (e: Event) => {
      const link = linkAt(e.target);
      if (link && !link.a.getAttribute('href')?.startsWith('#')) callbacks.current.onLinkHover?.(link.info);
    };
    const onOut = (e: Event) => {
      const from = linkAt(e.target)?.a;
      const to = linkAt((e as MouseEvent | FocusEvent).relatedTarget)?.a;
      if (from && from !== to) callbacks.current.onLinkHover?.(null);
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
    const listeners: [string, EventListener][] = [
      ['click', onClick as EventListener],
      // A middle click would open the link in a tab of its own, past the check.
      ['auxclick', ((e: MouseEvent) => e.button === 1 && onClick(e)) as EventListener],
      ['keydown', onKey as EventListener],
      ['mouseover', onOver],
      ['focusin', onOver],
      ['mouseout', onOut],
      ['focusout', onOut],
    ];
    // Through the prototype: a name in the body (`<img name="addEventListener">`) cannot stand in for them.
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    for (const [type, fn] of listeners) add.call(doc, type, fn);
    cleanup.current = () => {
      for (const [type, fn] of listeners) remove.call(doc, type, fn);
      callbacks.current.onLinkHover?.(null);
    };
    if (doc.URL !== 'about:blank') setArmed(true);
  };

  const armRef = useRef(arm);
  armRef.current = arm;

  // The body's document replaces the frame's first one when the answer starts, well before `load`: it gets
  // its listeners from that moment.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = setInterval(() => {
      const doc = ref.current?.contentDocument;
      if (doc) armRef.current(doc);
      if (doc && doc.URL !== 'about:blank' && doc.readyState !== 'loading' && timer) {
        clearInterval(timer);
        timer = null;
      }
    }, 16);
    return () => {
      if (timer) clearInterval(timer);
      cleanup.current?.();
    };
  }, []);

  const onLoad = () => {
    const doc = ref.current?.contentDocument;
    if (!doc?.documentElement) return;
    // Again on load: a document reopened since (document.open) has lost what was put on it.
    armedDoc.current = null;
    arm(doc);
    setArmed(true);
    measureRef.current?.();
    onReady?.();
    const view = doc.defaultView;
    if (view && 'ResizeObserver' in view) {
      const observer = new view.ResizeObserver(() => measureRef.current?.());
      observer.observe(doc.documentElement);
      if (doc.body) observer.observe(doc.body);
      const previous = cleanup.current;
      cleanup.current = () => {
        observer.disconnect();
        previous?.();
      };
    }
  };

  return (
    <iframe
      ref={ref}
      className={s.frame}
      title={t.messages.bodyFrame}
      src={renderUrl(id, theme, remoteImages)}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      style={armed ? { height } : { height, pointerEvents: 'none' }}
      onLoad={onLoad}
    />
  );
}
