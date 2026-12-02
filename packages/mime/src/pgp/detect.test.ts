import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMessage } from '../parse/parse.ts';
import { sanitizeEmail } from '../sanitize/index.ts';
import { detectInlinePgp, PGP_ENCRYPTED_SNIPPET, pgpBodyKind, pgpKindOfStructure } from './detect.ts';

const corpus = (f: string) =>
  new Uint8Array(readFileSync(new URL(`../../test/corpus/${f}`, import.meta.url)));
const parse = async (f: string) => parseMessage(corpus(f));

describe('PGP/MIME', () => {
  it('hands out the ciphertext of multipart/encrypted, never as a body, with the ciphertext part listed', async () => {
    const m = await parse('pgp-mime-encrypted.eml');
    expect(m.pgp).toMatchObject({ kind: 'encrypted', encryptedPartId: '2', armorValid: true });
    expect(m.pgp?.kind === 'encrypted' && m.pgp.ciphertext?.startsWith(PGP_ENCRYPTED_SNIPPET)).toBe(true);
    expect([m.text, m.html]).toEqual([null, null]);
    expect(m.attachments.map((a) => [a.partId, a.contentType, a.filename])).toEqual([
      ['2', 'application/octet-stream', 'encrypted.asc'],
    ]);
    expect(pgpBodyKind(m)).toBe('encrypted');
  });

  it('keeps a ciphertext part labelled text/html out of the body', async () => {
    const src = Buffer.from(corpus('pgp-mime-encrypted.eml'))
      .toString()
      .replace('Content-Type: application/octet-stream; name="encrypted.asc"', 'Content-Type: text/html')
      .replace(/Content-Disposition: inline[^\r]*\r\n/, '')
      .replace('-----BEGIN PGP MESSAGE-----', '<img src=x onerror=alert(1)>-----BEGIN PGP MESSAGE-----');
    const m = await parseMessage(Buffer.from(src));
    expect([m.text, m.html]).toEqual([null, null]);
    expect(m.attachments.map((a) => [a.partId, a.contentType])).toEqual([['2', 'text/html']]);
    expect(m.attachments[0]?.size).toBeGreaterThan(300);
    expect(m.pgp).toMatchObject({ kind: 'encrypted', armorValid: false });
  });

  it('hands out the signed entity byte for byte, in CRLF, and the signature', async () => {
    const m = await parse('pgp-mime-signed.eml');
    expect(m.pgp).toMatchObject({
      kind: 'signed',
      signedPartId: '1',
      signaturePartId: '2',
      micalg: 'pgp-sha512',
      armorValid: true,
    });
    if (m.pgp?.kind !== 'signed') return;
    expect(Buffer.from(m.pgp.signedData ?? []).toString()).toBe(
      readFileSync(new URL('../../test/corpus/pgp-mime-signed.eml', import.meta.url), 'latin1')
        .split('--sig-b\r\n')[1]
        ?.replace(/\r\n$/, ''),
    );
    expect(Buffer.from(m.pgp.signedData ?? []).toString()).toMatch(
      /^Content-Type: text\/plain[\s\S]*signed\.$/,
    );
    expect(m.pgp.signature).toMatch(/^-----BEGIN PGP SIGNATURE-----/);
    expect(m.text).toBe('Hello Bob, this message is signed.');
    expect(m.attachments.map((a) => a.contentType)).toEqual(['application/pgp-signature']);
    expect(pgpBodyKind(m)).toBe('signed');
  });

  it('ignores multipart/encrypted of another protocol, and PGP/MIME below the root', async () => {
    expect((await parse('pgp-encrypted-not-pgp.eml')).pgp).toBeNull();
    const signed = Buffer.from(corpus('pgp-mime-signed.eml')).toString();
    const [head, body] = [
      signed.slice(0, signed.indexOf('Content-Type: multipart/signed')),
      signed.slice(signed.indexOf('Content-Type: multipart/signed')),
    ];
    const wrapped = `${head}Content-Type: multipart/mixed; boundary="list"\r\n\r\n--list\r\n${body}\r\n--list\r\nContent-Type: text/plain\r\n\r\nList footer\r\n--list--\r\n`;
    const m = await parseMessage(Buffer.from(wrapped));
    expect(m.pgp).toBeNull();
    // A detached signature file still earns the "signed" line the browser checks.
    expect(pgpBodyKind(m)).toBe('signed');
  });

  it('reads the kind from an IMAP BODYSTRUCTURE root', () => {
    expect(
      pgpKindOfStructure({
        type: 'multipart/encrypted',
        parameters: { protocol: 'application/pgp-encrypted' },
      }),
    ).toBe('encrypted');
    expect(
      pgpKindOfStructure({ type: 'Multipart/Signed', parameters: { protocol: 'Application/PGP-Signature' } }),
    ).toBe('signed');
    expect(
      pgpKindOfStructure({
        type: 'multipart/signed',
        parameters: { protocol: 'application/pkcs7-signature' },
      }),
    ).toBeNull();
    expect(pgpKindOfStructure({ type: 'multipart/mixed' })).toBeNull();
  });
});

describe('inline PGP', () => {
  it('recognizes an armored text body', async () => {
    const enc = await parse('pgp-inline-encrypted.eml');
    expect(enc.pgp).toMatchObject({ kind: 'inline-encrypted', armorValid: true });
    expect(pgpBodyKind(enc)).toBe('encrypted');
    const signed = await parse('pgp-inline-signed.eml');
    expect(signed.pgp).toMatchObject({ kind: 'inline-signed', armorValid: true });
    expect(
      signed.pgp?.kind === 'inline-signed' && signed.pgp.armored.endsWith('-----END PGP SIGNATURE-----'),
    ).toBe(true);
    expect(pgpBodyKind(signed)).toBe('signed');
    expect(enc.html).toBeNull();
  });

  it('does not call a signed text next to HTML a signed message', async () => {
    const m = await parse('pgp-inline-signed-html.eml');
    expect(m.pgp?.kind).toBe('inline-signed');
    expect(pgpBodyKind(m)).toBeNull();
  });

  it('treats a quoted or pasted block as text', async () => {
    expect((await parse('pgp-inline-quoted.eml')).pgp).toBeNull();
    expect(
      detectInlinePgp('Look:\n-----BEGIN PGP MESSAGE-----\n\nAAAA\n-----END PGP MESSAGE-----'),
    ).toBeNull();
    expect(detectInlinePgp('-----BEGIN PGP MESSAGE-----\n\nno end line')).toBeNull();
  });

  it('flags damaged armor, and the HTML around it sanitizes to text', async () => {
    const m = await parse('pgp-armor-malformed.eml');
    expect(m.pgp).toBeNull();
    expect(m.attachments.map((a) => [a.filename, a.contentType])).toEqual([
      ['truncated.pgp', 'application/pgp-encrypted'],
    ]);
    expect(sanitizeEmail(m.html ?? '', { onWarning: () => {} })).not.toMatch(/<script/i);
    const eml = Buffer.from(corpus('pgp-inline-encrypted.eml')).toString();
    const lines = eml.slice(eml.indexOf('\r\n\r\n') + 4);
    expect(detectInlinePgp(lines)?.armorValid).toBe(true);
    expect(detectInlinePgp(lines.replace(/\n[A-Za-z0-9+/]{10}/, '\n!!!!!!!!!!'))).toMatchObject({
      armorValid: false,
    });
    expect(detectInlinePgp(lines.replace(/\n=[A-Za-z0-9+/]{4}\r?\n/, '\n=AAAA\n'))).toMatchObject({
      armorValid: false,
    });
  });

  it('lists a key attachment as a file', async () => {
    const m = await parse('pgp-keys-attachment.eml');
    expect(m.pgp).toBeNull();
    expect(m.text).toBe('My key is attached.');
    expect(m.attachments).toMatchObject([
      {
        partId: '2',
        contentType: 'application/pgp-keys',
        filename: 'OpenPGP_0x68E0DF63F10093B1.asc',
        disposition: 'attachment',
      },
    ]);
  });
});
