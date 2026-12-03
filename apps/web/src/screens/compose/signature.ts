// The signature of the identity a message goes out from (Réglages › Signatures assigns them). The server
// appends it itself, below the text and above the quote: the composer only shows which one will go, and
// sends `editedSignature: ''` when there must be none (turned off for the account, or removed here).
// Its HTML is parsed into an inert document (DOMParser runs no script and loads nothing) and only its text
// is shown: it never enters the page.
import type { Account } from '../../app/api.ts';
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

/** The signature as lines of text, as it reads in the message. */
export function signatureText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const br of doc.body.querySelectorAll('br')) br.replaceWith('\n');
  for (const el of doc.body.querySelectorAll(BLOCKS)) el.after('\n');
  return (doc.body.textContent ?? '')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l, i, all) => l || (i > 0 && all[i - 1]))
    .join('\n')
    .trim();
}

/** Whether the signature carries an image, shown as a note next to its text. */
export function signatureHasImage(html: string): boolean {
  return new DOMParser().parseFromString(html, 'text/html').body.querySelector('img') !== null;
}
