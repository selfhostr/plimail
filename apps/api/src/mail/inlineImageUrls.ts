// The images of a stored body as URLs (`inlineImages=url`, specs/api/mail-read.md#mailgetinlineimage), instead of
// `data:` URIs written again in every mail that holds them.
//
// `mail_inline_images` is shared by all users and a URL names an image only, so the route answers for a signature the
// body route gave this user, and one is given only for an image a stored body of theirs holds. Knowing a hash
// is not enough, nor is the 404 of a hash the table lacks different from the one of a bad signature.
import { createHmac } from 'node:crypto';
import { deriveKey } from '@plimail/core';
import type { InlineImageInfo } from '@plimail/mime';
import { imageHeaders, sameSignature } from './imageProxy.ts';

const PATH = '/api/mail/inline/';

/** The bytes a hash names never change. */
export const INLINE_IMAGE_CACHE_CONTROL = 'private, max-age=31536000, immutable';

export const inlineImageHeaders = (hash: string): Record<string, string> => ({
  ...imageHeaders(`"${hash.slice(0, 40)}"`),
  'Cache-Control': INLINE_IMAGE_CACHE_CONTROL,
});

/** The signature of one image, for the user it was served to. */
export type InlineImageSigner = (hash: string) => string;

const signingKeys = new Map<string, Buffer>();

/** Signs the images served to `userId`, under a key of its own: a proxy signature (imageSigner) is not one. */
export function inlineImageSigner(encryptionKey: string, userId: string): InlineImageSigner {
  let key = signingKeys.get(encryptionKey);
  if (!key) {
    key = deriveKey(encryptionKey, 'inline-image-url');
    signingKeys.set(encryptionKey, key);
  }
  const k = key;
  return (hash) => createHmac('sha256', k).update(`${userId}\n${hash}`).digest('base64url').slice(0, 32);
}

export function inlineSignatureValid(sign: InlineImageSigner, hash: string, given: string | undefined) {
  return !!given && /^[0-9a-f]{64}$/.test(hash) && sameSignature(sign(hash), given);
}

export const inlineImageUrl = (hash: string, sign: InlineImageSigner): string =>
  `${PATH}${hash}?s=${sign(hash)}`;

/** An image a body is served with by URL, and the size it shows at. */
export type InlineImageUrl = { url: string; size: InlineImageInfo['size'] };

// CSS of a mail that would make the rules of `imageRoomCss` give another size than the image has by itself.
const SIZES_ITS_IMAGES =
  /aspect-ratio|contain-intrinsic|image-orientation|image-resolution|content\s*:[^;}]{0,200}(?:url|image-set)\(/i;

/**
 * Style rules that give each image, before it is there, the size it will have by itself. The natural size of a
 * size-contained image is its `contain-intrinsic-size`, loaded or not, and everything the mail says (attributes, a
 * class, `max-width: 100%`, one side only) applies to it as to the image; the markup stays as it is. `:where` weighs
 * nothing, so any rule of the mail wins. Left out: an image of unknown size, and one with a `srcset`, whose natural
 * size depends on the candidate the browser takes.
 *
 * Chromium shrinks a `contain: size` image in a flex row, where it keeps one contained in width only (the height
 * follows by the ratio); Firefox stretches the latter to the whole line until it is loaded. Safari takes both.
 * test/inlineImageLayout.e2e.ts compares the layouts in the three.
 */
export function imageRoomCss(html: string | null, images: ReadonlyMap<string, InlineImageUrl>): string {
  if (!html || SIZES_ITS_IMAGES.test(html)) return '';
  const rules: string[] = [];
  const selectors: string[] = [];
  for (const { url, size } of images.values()) {
    if (!size || !html.includes(url)) continue;
    const { width: w, height: h } = size;
    const selector = `img[src="${url}"]:not([srcset])`;
    selectors.push(selector);
    rules.push(
      `:where(${selector}){contain:inline-size;contain-intrinsic-size:${w}px ${h}px;aspect-ratio:auto ${w}/${h}}`,
    );
  }
  if (rules.length === 0) return '';
  return [...rules, `@supports (-moz-appearance:none){:where(${selectors.join(',')}){contain:size}}`].join(
    '\n',
  );
}
