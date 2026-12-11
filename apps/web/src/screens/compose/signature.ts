// The signature of the identity a message goes out from (Réglages › Signatures assigns them). The server
// appends it itself, below the text and above the quote: the composer only shows which one will go, and
// sends `editedSignature: ''` when there must be none (turned off for the account, or removed here).
// Its HTML is parsed into an inert document (DOMParser runs no script and loads nothing) and only its text
// and the images a preview may draw are shown, each where it stands: the HTML never enters the page.
import type { Account } from '../../app/api.ts';
import { isShownImage } from '../../settings/signatures/images.ts';
import { senderOf } from './draft.ts';

/** What a signature is read from: an account of `accounts.list` and its aliases. */
type Signed = Pick<Account, 'id' | 'signature' | 'signature_enabled'> & {
  aliases: readonly { id: string; signature: string | null }[];
};

/** The stored signature for `from` (`account:<id>` or `alias:<aliasId>:<accountId>`), null for none. */
export function signatureOf(accounts: readonly Signed[], from: string): string | null {
  const { accountId, aliasId } = senderOf(from);
  const account = accounts.find((a) => a.id === accountId);
  if (!account || account.signature_enabled === false) return null;
  let html = account.signature;
  if (aliasId) {
    const alias = account.aliases.find((al) => al.id === aliasId);
    // An alias without its own signature inherits the account's (spec, "Identity").
    if (alias && alias.signature !== null) html = alias.signature;
  }
  return html?.trim() ? html : null;
}

const BLOCKS = 'p,div,li,tr,h1,h2,h3,h4,blockquote,table';

function linesOf(body: HTMLElement): string {
  for (const br of body.querySelectorAll('br')) br.replaceWith('\n');
  for (const el of body.querySelectorAll(BLOCKS)) el.after('\n');
  return (body.textContent ?? '')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l, i, all) => l || (i > 0 && all[i - 1]))
    .join('\n')
    .trim();
}

/** The signature as lines of text, as it reads in the message. */
export function signatureText(html: string): string {
  return linesOf(new DOMParser().parseFromString(html, 'text/html').body);
}

type SignatureImage = { src: string; alt: string; width?: number; height?: number };
export type SignaturePart = { text: string } | SignatureImage;

/** A `width` or `height` attribute as the pixels it gives, undefined when it gives none. */
function pixels(value: string | null): number | undefined {
  const n = /^\s*(\d{1,4})(?:px)?\s*$/.exec(value ?? '')?.[1];
  return n && Number(n) > 0 ? Number(n) : undefined;
}

/** Stands for an image in the text while its lines are read; the signature's own are dropped first. */
const SLOT = '\uFFFC';

/**
 * The signature as it reads in the message, its images where they stand (between two lines, in a line):
 * text with its line breaks, and the images a preview may draw (`isShownImage`) at the size they go at.
 * The others are left out.
 */
export function signatureParts(html: string): SignaturePart[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeValue?.includes(SLOT)) node.nodeValue = node.nodeValue.replaceAll(SLOT, '');
  }
  const images: SignatureImage[] = [];
  for (const img of doc.body.querySelectorAll('img')) {
    const src = (img.getAttribute('src') ?? '').trim();
    if (isShownImage(src)) {
      const width = pixels(img.getAttribute('width'));
      const height = pixels(img.getAttribute('height'));
      images.push({
        src,
        alt: img.getAttribute('alt') ?? '',
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
      });
      img.replaceWith(SLOT);
    } else {
      img.remove();
    }
  }
  const parts: SignaturePart[] = [];
  linesOf(doc.body)
    .split(SLOT)
    .forEach((text, i) => {
      const image = images[i - 1];
      if (image) parts.push(image);
      if (text) parts.push({ text });
    });
  return parts;
}

/** Whether the signature carries an image, shown as a note next to its text. */
export function signatureHasImage(html: string): boolean {
  return new DOMParser().parseFromString(html, 'text/html').body.querySelector('img') !== null;
}
