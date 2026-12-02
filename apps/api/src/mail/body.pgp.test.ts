// `pgp` of a message body, over real PGP/MIME and inline OpenPGP messages (apps/api/test/fixtures/pgp).
// The fixtures are run through the engine's parser, as the engine does before it stores a body.
import { readFileSync } from 'node:fs';
import { PGP_ENCRYPTED_SNIPPET, parseMessage } from '@plimail/mime';
import { describe, expect, it } from 'vitest';
import { type BodyRow, pgpOf } from './body.ts';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../test/fixtures/pgp/${name}.eml`, import.meta.url)));

/** The row the engine leaves for a message: its body columns and the snippet (the marker when encrypted). */
async function rowOf(name: string): Promise<BodyRow> {
  const m = await parseMessage(fixture(name));
  const encrypted = m.pgp?.kind === 'encrypted' || m.pgp?.kind === 'inline-encrypted';
  return {
    snippet: encrypted ? PGP_ENCRYPTED_SNIPPET : (m.text ?? '').slice(0, 200),
    body_html: m.html,
    body_text: m.text,
    attachments: m.attachments.map((a) => ({
      part: a.partId,
      filename: a.filename ?? '',
      type: a.contentType,
      size: a.size,
    })),
  } as BodyRow;
}

describe('pgpOf', () => {
  it.each([
    ['pgp-mime-encrypted', 'encrypted'],
    ['pgp-inline-encrypted', 'encrypted'],
    ['pgp-mime-signed', 'signed'],
    ['pgp-inline-signed', 'signed'],
    // The HTML is what is shown, and nothing signs it: not a signed message.
    ['pgp-inline-signed-html', null],
    // The armor is quoted below a line of text, not at the start.
    ['pgp-inline-quoted', null],
  ])('%s is %s', async (name, expected) => {
    expect(pgpOf(await rowOf(name))).toBe(expected);
  });

  it('is null for ordinary mail and for a row without a body yet', () => {
    expect(
      pgpOf({ snippet: 'Hello', body_html: '<p>Hello</p>', body_text: 'Hello', attachments: [] }),
    ).toBeNull();
    expect(pgpOf({ snippet: null, body_html: null, body_text: null, attachments: null })).toBeNull();
  });

  it('knows an encrypted message from its snippet alone (the list marker, before any body fetch)', () => {
    expect(pgpOf({ snippet: PGP_ENCRYPTED_SNIPPET, body_html: null, body_text: null, attachments: [] })).toBe(
      'encrypted',
    );
  });
});
