// The animated emoji of Noto (Google, CC BY 4.0, see THIRD-PARTY): small animated WebP files that the instance serves
// itself under `/emoji-anim/`, one per emoji, with an `index.json` giving the length of one turn of each. Nothing is
// fetched until an emoji drawn large asks for it; an emoji with no file is moved by CSS instead.
import { prefersReducedMotion } from '../motion/reduced.ts';

const BASE = '/emoji-anim/';
/** The files are made to play this many turns and stop on the last frame. */
export const TURNS = 2;

export type Animation = { url: string; ms: number };

let index: Promise<Record<string, number>> | null = null;

function loadIndex(): Promise<Record<string, number>> {
  index ??= fetch(`${BASE}index.json`)
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, number>>) : {}))
    .catch(() => ({}));
  return index;
}

/** `1f44d_1f3fd` for 👍🏽: the name of an emoji's file, with its `fe0f` as Noto writes it. */
export function codeOf(glyph: string): string {
  return [...glyph].map((c) => (c.codePointAt(0) ?? 0).toString(16)).join('_');
}

/** The names a glyph may have in the index: as typed, without the emoji selector, with one at the end. */
export function candidates(glyph: string): string[] {
  const code = codeOf(glyph);
  const bare = code.replaceAll('_fe0f', '');
  return [...new Set([code, bare, `${bare}_fe0f`])];
}

/** The animation of an emoji, or null when there is none (or when motion is off). */
export async function animationOf(glyph: string): Promise<Animation | null> {
  if (prefersReducedMotion()) return null;
  const files = await loadIndex();
  const name = candidates(glyph).find((c) => c in files);
  return name ? { url: `${BASE}${name}.webp`, ms: files[name] as number } : null;
}

/** Waits for the picture to be decoded, so that the swap from the still emoji does not flash. False when it fails. */
export function decoded(url: string): Promise<boolean> {
  const img = new Image();
  img.src = url;
  return img.decode().then(
    () => true,
    () => false,
  );
}

/** A reset for the tests. */
export function forgetAnimations(): void {
  index = null;
}
