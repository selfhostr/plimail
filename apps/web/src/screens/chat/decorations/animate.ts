// The animated decorations (specs/api/chat-decorations.md, « Animation in the web client »). One pair of listeners for
// the page finds the still image of what is under the pointer or the keyboard focus, and an animated image takes its
// place for whole turns: a turn begins and ends on the still image, so neither change is seen. Only the lazy chunks of
// the chat import this file.
import type { ChatDecorationId } from '@plimail/contract';
import { prefersReducedMotion } from '../../../motion/reduced.ts';

type Still = HTMLImageElement;

const STILL = 'img[data-decoration]';
/** From this width of the avatar's box (px) the large file is played. */
const BIG_FROM = 64;
/** A pointer that only crosses a badge downloads nothing (ms). */
const INTENT_MS = 80;
/** A turn is cut inside the first image of the next one, which is the still image, not on its very edge (ms). */
const INTO_NEXT_MS = 20;
/** Later than this in a turn, the image has visibly moved: no place to stop (ms). */
const LATE_MS = 100;

let animated: ReadonlySet<string> = new Set();
let hovered: Still | null = null;
let focused: Still | null = null;
const running = new Set<Still>();

/** The decorations that have animated images (`features.decorations.animated` of chat.me). */
export function setAnimated(ids: readonly ChatDecorationId[]): void {
  animated = new Set(ids);
}

const wanted = (still: Still) => still === hovered || still === focused;

function animatedUrl(still: Still): string | null {
  const src = still.getAttribute('src');
  if (!src || !animated.has(still.dataset.decoration ?? '')) return null;
  const big = (still.parentElement?.clientWidth ?? 0) >= BIG_FROM;
  return src.replace(/(?:-small)?\.webp/, big ? '-anim.webp' : '-anim-small.webp');
}

/** The length of a turn of an animated WebP (ms), the sum of its images' durations; 0 when it is not one. */
export function turnOf(bytes: ArrayBuffer): number {
  const v = new DataView(bytes);
  let ms = 0;
  // After « RIFF », the size and « WEBP »: chunks of a name, a size and their content, padded to an even size.
  for (let at = 12; at + 8 <= v.byteLength; ) {
    const size = v.getUint32(at + 4, true);
    // « ANMF »: the duration is the 24 bits after the place and the size of the image (12 bytes).
    if (v.getUint32(at) === 0x414e4d46 && at + 24 <= v.byteLength)
      ms += v.getUint32(at + 20, true) & 0xffffff;
    at += 8 + size + (size % 2);
  }
  return ms;
}

type Loaded = { blob: Blob; turn: number };
const loading = new Map<string, Promise<Loaded>>();

/** Two badges asking at once share a download; later ones are the browser's cache's (the URL never changes content). */
function load(url: string): Promise<Loaded> {
  const under = loading.get(url);
  if (under) return under;
  const asked = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    const bytes = await res.arrayBuffer();
    return { blob: new Blob([bytes], { type: 'image/webp' }), turn: turnOf(bytes) };
  })().finally(() => loading.delete(url));
  loading.set(url, asked);
  return asked;
}

const nextFrame = () => new Promise((done) => requestAnimationFrame(done));

/** Waits until `time` (of `performance.now()`), or until `signal`. */
const until = (time: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const timer = setTimeout(done, time - performance.now());
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      done();
    });
  });

/** Whole turns over `still`, one at least, as long as it is wanted. False when nothing was played. */
async function turns(still: Still, url: string, once: boolean): Promise<boolean> {
  const { blob, turn } = await load(url);
  const go = () => turn > 0 && still.isConnected && !document.hidden && (once || wanted(still));
  if (!go()) return false;
  // An address of its own for each play: images of one address share their clock, so that a second hover, or the same
  // badge elsewhere on the page, would begin in the middle of a turn.
  const src = URL.createObjectURL(blob);
  const img = new Image();
  const cut = new AbortController();
  try {
    img.className = still.className;
    img.style.cssText = still.style.cssText;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.draggable = false;
    img.decoding = 'sync';
    img.dataset.animated = still.dataset.decoration;
    img.src = src;
    await img.decode();
    if (!go()) return false;
    // Another decoration in the same place, or a page out of sight (its images stop, the clock does not): back at once.
    const { signal } = cut;
    const shown = still.src;
    still.addEventListener('load', () => still.src !== shown && cut.abort(), { signal });
    document.addEventListener('visibilitychange', () => cut.abort(), { signal });
    still.after(img);
    still.style.visibility = 'hidden';
    await nextFrame();
    const start = performance.now();
    for (let n = 1; ; ) {
      await until(start + n * turn + INTO_NEXT_MS, signal);
      if (signal.aborted || !still.isConnected) break;
      const played = performance.now() - start;
      n = Math.floor(played / turn) + 1;
      // A busy page wakes up late, in the middle of the next turn: that one is played to its end too.
      if (played % turn < LATE_MS && (!wanted(still) || prefersReducedMotion())) break;
    }
    // Hidden for a while, the still image may have lost its pixels.
    if (!signal.aborted) await still.decode().catch(() => {});
    return true;
  } finally {
    cut.abort();
    still.style.visibility = '';
    img.remove();
    URL.revokeObjectURL(src);
  }
}

async function play(still: Still, once = false): Promise<void> {
  if (running.has(still) || prefersReducedMotion()) return;
  const url = animatedUrl(still);
  if (!url) return;
  running.add(still);
  // A file that does not come or does not decode: the still image stays.
  const played = await turns(still, url, once).catch(() => false);
  running.delete(still);
  // Back on it during the very last moment of a turn.
  if (played && wanted(still)) void play(still);
}

/** One turn of the decoration inside `box`, whatever the pointer does. */
export function playOnce(box: Element | null): void {
  const still = box?.querySelector<Still>(STILL);
  if (still) void play(still, true);
}

/**
 * The still image that `target` moves: that of the zone it is in (a row, a tile, an avatar; for the header of a message,
 * the photo beside it), else that of the button or link it is in.
 */
function stillOf(target: EventTarget | null): Still | null {
  if (!(target instanceof Element)) return null;
  const zone = target.closest('[data-decoration-zone]');
  return (
    zone?.querySelector<Still>(STILL) ??
    zone?.closest('article')?.querySelector<Still>(STILL) ??
    target.closest('button, a')?.querySelector<Still>(STILL) ??
    null
  );
}

/** Follows the pointer and the keyboard focus over the page; returns what stops it. */
export function followPointer(): () => void {
  const end = new AbortController();
  const { signal } = end;
  let intent: ReturnType<typeof setTimeout> | undefined;
  const hover = (still: Still | null) => {
    if (still === hovered) return;
    hovered = still;
    clearTimeout(intent);
    if (still) intent = setTimeout(() => void play(still), INTENT_MS);
  };
  const focus = (still: Still | null) => {
    focused = still;
    if (still) void play(still);
  };
  document.addEventListener('pointerover', (e) => e.pointerType !== 'touch' && hover(stillOf(e.target)), {
    signal,
  });
  // Out of the window.
  document.addEventListener('pointerout', (e) => e.relatedTarget === null && hover(null), { signal });
  document.addEventListener(
    'focusin',
    (e) =>
      focus(e.target instanceof Element && e.target.matches(':focus-visible') ? stillOf(e.target) : null),
    { signal },
  );
  document.addEventListener('focusout', () => focus(null), { signal });
  return () => {
    end.abort();
    hover(null);
    focus(null);
  };
}
