// Every difference the differential finds between the old backend and packages/mime on the corpus,
// with its verdict. A difference not listed here fails the test, and so does a listed one that is gone.
//
// Found and fixed in this package (these messages now agree): UTF-7 encoded words (ew-utf-7), a nested
// boundary that extends the outer one (boundary-prefix-nested), a text/plain attachment paired with the
// body's part number (rfc2231-latin1-filename), parts of an inline forwarded message without a part
// number (rfc822-forward-inline), bidirectional overrides in file names (attachment-bidi-name), the versions
// of an alternative nested in another joined into one body (nested-alt-in-alt).
import type { Field } from './compare.ts';

export type Verdict = 'better' | 'harmless' | 'worse, not fixed';
export interface Explanation {
  verdict: Verdict;
  why: string;
}

const WINDOWS_1252 =
  'bytes that are not UTF-8 are read as Windows-1252, per header line or for an undeclared body; the old one showed U+FFFD';
const CALENDAR =
  'parseMessage returns the invitation in `calendars`; the readable card is rendered by packages/imap (downloadBody), as the old fetchMessageBody did';
const POSTAL_TEXT_PARTS =
  'postal-mime reads an inline text part that has a file name as body text; in the reader packages/imap lists such parts as attachments and hands parseMessage only the body parts';
const LAST_ALTERNATIVE =
  'the plain text is the last version of the multipart/alternative that has one (RFC 2046 5.1.4: the last is the preferred), and no other version is shown with it; the old one took the first text/plain anywhere in the message';
const INLINE_FORWARD =
  'an inline message/rfc822 is shown in the body after the outer text, with its From/Subject/Date/To; the old reader showed only the forwarded text (in place of the outer one) or HTML. packages/imap lists any message/rfc822 as an attachment, so the reader is unchanged';

const IMAP_NAMELESS =
  'parseMessage gives a nameless attachment filename null; the reader\'s list is built by packages/imap (body/structure.ts), which names it "attachment" as the old one did (download.test.ts)';

const all = (fields: Field[], verdict: Verdict, why: string) =>
  Object.fromEntries(fields.map((f) => [f, { verdict, why }])) as Partial<Record<Field, Explanation>>;

export const EXPLAINED: Record<string, Partial<Record<Field, Explanation>>> = {
  '8bit-body-no-charset.eml': all(['text'], 'better', WINDOWS_1252),
  'no-content-type-8bit.eml': all(['text'], 'better', WINDOWS_1252),
  'raw8bit-latin1-subject.eml': all(['subject', 'from'], 'better', WINDOWS_1252),
  'raw8bit-mixed-lines.eml': all(['from', 'to'], 'better', WINDOWS_1252),
  'addresses-weird.eml': all(
    ['to', 'cc'],
    'better',
    'entries without a usable address (a group name, "No Address", "broken@", "@nolocal.test") are dropped; the old one stored them as "<>" or "missing_mailbox@missing_domain"',
  ),
  'ew-address-comma-in-name.eml': all(
    ['cc'],
    'better',
    'a group is flattened into its members; the old one also listed the group name as a recipient without an address',
  ),
  'boundary-missing.eml': all(
    ['text'],
    'better',
    'a multipart without a boundary parameter is shown as its text; the old one showed an empty message',
  ),
  'nul-bytes.eml': all(
    ['html.text'],
    'better',
    'a NUL byte in HTML text is dropped; the old one kept it as U+FFFD',
  ),
  'attachment-no-filename.eml': all(['attachments'], 'harmless', IMAP_NAMELESS),
  'attachment-uppercase-disposition-no-name.eml': all(['attachments'], 'harmless', IMAP_NAMELESS),
  'ew-utf8-split-charset-case.eml': all(
    ['subject'],
    'better',
    'adjacent encoded words of one charset are joined whatever the case of its name and whether B or Q, so a character split between them is decoded whole; the old one joined only identical labels',
  ),
  'cid-case-and-location.eml': all(
    ['attachments', 'html.attrs', 'html.urls'],
    'harmless',
    'parseMessage leaves a Content-Location image unresolved and listed; packages/imap (body/download.ts) embeds images referenced by Content-Location inside a multipart/related and matches Content-IDs case-insensitively, as the old one did (download.test.ts)',
  ),
  'rfc822-forward-attached.eml': all(
    ['attachments'],
    'harmless',
    "an attached message without a name has filename null; the old one named it after its subject, which is the listing's job (packages/imap)",
  ),
  'cid-variations.eml': all(
    ['attachments'],
    'harmless',
    'which Content-ID parts show inline rather than in the list is decided from the HTML by packages/imap; parseMessage reports every Content-ID, trimmed. The old one did not match " <spaced@x> " and named nameless images "image.png"',
  ),
  'duplicate-headers.eml': all(
    ['subject'],
    'harmless',
    "with two Subject headers the first is taken, as for From; the old one took the server ENVELOPE's, which is the last on Dovecot",
  ),
  'html-attribute-breakouts.eml': all(
    ['html.text'],
    'harmless',
    'one space more in the escaped text after <plaintext>; the same tags, attributes and URLs survive',
  ),
  'calendar-only.eml': all(['text', 'html.tags', 'html.attrs', 'html.text'], 'harmless', CALENDAR),
  'named-text-inline.eml': all(
    ['text', 'attachments', 'html.tags', 'html.text'],
    'harmless',
    POSTAL_TEXT_PARTS,
  ),
  'rfc822-forward-inline.eml': all(
    ['text', 'html.tags', 'html.attrs', 'html.urls', 'html.text'],
    'harmless',
    INLINE_FORWARD,
  ),
  'pgp-encrypted-not-pgp.eml': all(
    ['text', 'attachments'],
    'better',
    'multipart/encrypted of a protocol other than OpenPGP: both parts are listed as files; the old one showed the control part ("Version: 9") as the message text and hid the encrypted payload',
  ),
  'nested-alt-in-alt.eml': all(['text'], 'better', LAST_ALTERNATIVE),
  'alt-text-only.eml': all(['text'], 'better', LAST_ALTERNATIVE),
};
