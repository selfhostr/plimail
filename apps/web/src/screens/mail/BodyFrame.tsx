// The only place a message body is shown: the backend's render route in a sandboxed iframe (plan, "Mail
// rendering"). No scripts, no forms; `allow-same-origin` only lets this side measure the height, open links
// in a new tab and forward the list's shortcut keys.
import { buildPath, buildQuery, route } from '@plimail/client';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { INLINE_IMAGES } from '../../app/bodyRequest.ts';
import { t } from '../../strings.ts';
import { openMailto } from '../compose/mailto.ts';
import s from './ReadingPane.module.css';
import { analyzeLink, type LinkInfo } from './safety/links.ts';

export const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

export type BodyTheme = 'dark' | 'light';

/**
 * `remoteImages`: this view only, as `mail.getBody` takes it (the sender is not added to any list).
 * `inline`: the images as URLs the frame fetches itself (app/bodyRequest.ts); false is the page with its images
 * inside, for what is read once and at once (print).
 */
export function renderUrl(id: string, theme: BodyTheme, remoteImages = false, inline = true): string {
  return (
    buildPath(route('mail.renderBody').path, { id }) +
    buildQuery({
      theme,
      remoteImages: remoteImages ? '1' : undefined,
      ...(inline ? INLINE_IMAGES : {}),
    })
  );
}

export function openLink(link: LinkInfo) {
  window.open(link.href, '_blank', 'noopener,noreferrer');
}

/** Longer than any text a link shows; a mail of one endless link is not read whole. */
const TEXT_MAX = 2000;

/** `el` is drawn at all: neither it nor what holds it, up to the link, is taken away or see-through. */
function drawn(el: Element, top: Element): boolean {
  for (let e: Element | null = el; e; e = e === top ? null : e.parentElement) {
    const style = getComputedStyle(e);
    if (style.display === 'none' || Number.parseFloat(style.opacity) < 0.05) return false;
  }
  return true;
}

/** The text straight in `el` can be read: it has a size and a colour. */
function legible(el: Element): boolean {
  const style = getComputedStyle(el);
  return !(
    style.visibility === 'hidden' ||
    Number.parseFloat(style.fontSize) < 2 ||
    /^(?:transparent$|rgba\(.*,\s*0\)$|.*\/\s*0\)$)/.test(style.color)
  );
}

/** Starts a line, or ends one. */
function breaks(el: Element): boolean {
  if (el.nodeName === 'BR') return true;
  const style = getComputedStyle(el);
  return !/^(?:inline|contents)/.test(style.display) && !/left|right/.test(style.cssFloat);
}

/** The text of a link as a person reads it: what is hidden in it left out, a space where a line ends. */
export function readableText(a: Element): string {
  let out = '';
  // This page's own document walks the frame's nodes: a name in the body cannot stand in for the method.
  const walker = document.createTreeWalker(a, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && out.length < TEXT_MAX) {
    const node = walker.currentNode;
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!el || !drawn(el, a)) continue;
    if (el === node) out += breaks(el) ? ' ' : '';
    else if (legible(el)) out += node.nodeValue ?? '';
  }
  return out.slice(0, TEXT_MAX).trim();
}

/** The link under an event, read from its href and its text (or its image's alt) only. */
function linkAt(target: EventTarget | null): { a: HTMLAnchorElement; info: LinkInfo | null } | null {
  const a = (target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!a) return null;
  const text = readableText(a) || a.querySelector('img[alt]')?.getAttribute('alt') || '';
  return { a, info: analyzeLink(a.href, text) };
}

// The warning drawn after a link whose text or domain can fool someone: an amber triangle, as an image of the
// page's own stylesheet (the frame's CSP allows inline style and data: images, and nothing runs in it).
const WARNING_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#c27a00" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
)}`;
export const LINK_MARK_CSS = `a[data-plimail-link="suspect"]::after{all:initial!important;content:""!important;display:inline-block!important;width:14px!important;height:14px!important;margin-left:3px!important;vertical-align:-2px!important;background:url("${WARNING_ICON}") no-repeat center/contain!important}`;

/** Images and tables never outgrow the pane (a narrow window scrolls nothing sideways); small images stay small. */
export const FIT_CSS = `img{max-width:100%!important;height:auto!important}table{max-width:100%!important}`;

/**
 * Every link of the body says where it really goes in its tooltip (its title, whatever the mail wrote there),
 * and one whose text or domain can fool someone is marked with a warning sign. Done from this side on the
 * frame's document, through the prototypes: a name in the body (`<img name="querySelectorAll">`) cannot
 * stand in for them. Nothing is added to the frame but attributes and two stylesheets.
 */
export function markLinks(doc: Document) {
  const all = Document.prototype.querySelectorAll.call(doc, 'a[href]');
  const set = Element.prototype.setAttribute;
  for (const a of Array.from(all) as HTMLAnchorElement[]) {
    if (Element.prototype.getAttribute.call(a, 'href')?.startsWith('#')) continue;
    const info = linkAt(a)?.info;
    if (!info) continue;
    if (info.reasons.length > 0) {
      set.call(a, 'data-plimail-link', 'suspect');
      set.call(a, 'title', t.safety.linkLeadsTo(info.displayHost));
    } else {
      Element.prototype.removeAttribute.call(a, 'data-plimail-link');
      set.call(a, 'title', info.href);
    }
  }
  const root =
    Document.prototype.querySelector.call(doc, 'head') ??
    Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement')?.get?.call(doc);
  // Once per document. The sign of a suspect link comes first in it, in a layer no other sheet can name: the
  // `!important` of the first layer wins over every other one, so no rule of the mail hides it. The fit comes last.
  if (!root || styled.has(doc)) return;
  styled.add(doc);
  const sheet = (css: string, before: Node | null) => {
    const style = Document.prototype.createElement.call(doc, 'style');
    style.textContent = css;
    Node.prototype.insertBefore.call(root, style, before);
  };
  sheet(`@layer{${LINK_MARK_CSS}}`, root.firstChild);
  sheet(FIT_CSS, null);
}

const styled = new WeakSet<Document>();

/** The tallest a body's frame gets. A longer mail scrolls inside its frame, and what is below it stays in reach. */
export const MAX_FRAME_HEIGHT = 100_000;

/**
 * Gives the frame the height of its content and returns it. A content that grows only because its frame did (sized
 * in `vh`) would never end: it is measured in a frame as tall as this window, and keeps that height.
 */
export function fitFrame(frame: HTMLElement, contentHeight: () => number): number {
  const at = (px: number) => {
    frame.style.height = `${px}px`;
    return Math.ceil(contentHeight());
  };
  const wanted = Math.min(Math.ceil(contentHeight()), MAX_FRAME_HEIGHT);
  if (at(wanted) <= wanted || wanted === MAX_FRAME_HEIGHT) return wanted;
  const settled = Math.min(at(window.innerHeight), MAX_FRAME_HEIGHT);
  at(settled);
  return settled;
}

/** Keyed by message, theme and images by its parent, so that a new body starts from a fresh frame. */
export function BodyFrame({
  id,
  theme,
  remoteImages = false,
  onReady,
  placeholder,
  held = false,
  onLinkHover,
  onLinkOpen = openLink,
}: {
  id: string;
  theme: BodyTheme;
  remoteImages?: boolean;
  /** The body has loaded and been measured (the print sheet waits for it). */
  onReady?: () => void;
  /** Shown until the body has been measured: the frame is a second request and has no height before it. */
  placeholder?: ReactNode;
  /** The page is asked for ahead of what says whether it may show: nothing of it does until this is false. */
  held?: boolean;
  /** The link under the pointer or the focus, null when it leaves: its real domain is shown. */
  onLinkHover?: (link: LinkInfo | null) => void;
  /** A web or mail link was clicked; the default opens it in a new tab, cut from this page. */
  onLinkOpen?: (link: LinkInfo) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const [measured, setMeasured] = useState(false);
  // `load` fired and the frame's document cannot be read (failed load, error page of another origin): the
  // placeholder would otherwise stay for ever, as if the body were still coming.
  const [unreadable, setUnreadable] = useState(false);
  // Clicks reach the body only once its listeners are on (a slow image can hold `load` back for seconds).
  const [armed, setArmed] = useState(false);
  const armedDoc = useRef<Document | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const measureRef = useRef<(() => void) | null>(null);
  const early = useRef<ResizeObserver | null>(null);
  /** Ends the wait for the page, when there is one. */
  const waiting = useRef<(() => void) | null>(null);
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
      const content = () => Math.max(root.getBoundingClientRect().height, doc.body?.scrollHeight ?? 0);
      setHeight(ref.current ? fitFrame(ref.current, content) : Math.ceil(content()));
      setMeasured(true);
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

  const stopWaiting = useCallback(() => {
    waiting.current?.();
    waiting.current = null;
  }, []);

  const armRef = useRef(arm);
  armRef.current = arm;

  // The body's document replaces the frame's first one when the answer starts, well before `load`: it gets
  // its listeners from that moment.
  const waitForPage = useCallback(() => {
    stopWaiting();
    const look = () => {
      const doc = ref.current?.contentDocument;
      if (doc) armRef.current(doc);
      if (doc && doc.URL !== 'about:blank' && doc.readyState !== 'loading') {
        stopWaiting();
        // The body is laid out once it is parsed: it shows now, not when its last image has come (`load`).
        // A frame that has not loaded keeps its height at 0 for as long as a slow image holds `load` back.
        measureRef.current?.();
        markLinks(doc);
        const view = doc.defaultView;
        if (view && 'ResizeObserver' in view) {
          early.current = new view.ResizeObserver(() => measureRef.current?.());
          early.current.observe(doc.documentElement);
          if (doc.body) early.current.observe(doc.body);
        }
      }
    };
    // By both: a busy browser goes on drawing (the placeholder moves) and lets its timers wait for seconds, and it
    // draws nothing in a tab behind another.
    const timer = setInterval(look, 16);
    let frame = 0;
    const next = () => {
      frame = requestAnimationFrame(next);
      look();
    };
    frame = requestAnimationFrame(next);
    waiting.current = () => {
      clearInterval(timer);
      cancelAnimationFrame(frame);
    };
  }, [stopWaiting]);

  useEffect(() => {
    waitForPage();
    return () => {
      stopWaiting();
      early.current?.disconnect();
      cleanup.current?.();
    };
  }, [waitForPage, stopWaiting]);

  // A page that failed while it was held is asked for once more: it is now that it is needed.
  const wasHeld = useRef(held);
  useEffect(() => {
    if (held || !wasHeld.current) return;
    wasHeld.current = false;
    if (!unreadable || !ref.current) return;
    setUnreadable(false);
    ref.current.src = renderUrl(id, theme, remoteImages);
    // Its text shows when it comes, as the first time, not with its last image.
    waitForPage();
  }, [held, unreadable, id, theme, remoteImages, waitForPage]);

  const onLoad = () => {
    const doc = ref.current?.contentDocument;
    if (!doc?.documentElement) {
      // A page that cannot be read never will be: nothing more to wait for.
      stopWaiting();
      setUnreadable(true);
      return;
    }
    // Again on load: a document reopened since (document.open) has lost what was put on it.
    armedDoc.current = null;
    arm(doc);
    early.current?.disconnect();
    setArmed(true);
    measureRef.current?.();
    markLinks(doc);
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
    <>
      {unreadable && !held ? (
        <p role="alert" className={s.error}>
          {t.messages.bodyError}
        </p>
      ) : measured && !held ? null : (
        placeholder
      )}
      {/* Held, the frame has the width it will have, so that it is measured once, and takes no room. */}
      <div style={held ? { height: 0, overflow: 'hidden', visibility: 'hidden' } : { display: 'contents' }}>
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
      </div>
    </>
  );
}
