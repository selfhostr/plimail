import '../test/pgpRealm.ts';
import { describe, expect, it } from 'vitest';
import { RAW_ENCRYPTED, RAW_SIGNED, RAW_TAMPERED } from '../mocks/pgpKeys.ts';
import { analyzeRaw, deliveryAddresses } from './mime.ts';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('analyzeRaw', () => {
  it('finds the ciphertext of a PGP/MIME encrypted message', async () => {
    const found = await analyzeRaw(bytes(RAW_ENCRYPTED));
    expect(found?.kind).toBe('encrypted');
    expect(found && 'armored' in found ? found.armored : '').toMatch(
      /^-----BEGIN PGP MESSAGE-----[\s\S]+-----END PGP MESSAGE-----$/,
    );
  });

  it('cuts the signed part and the signature of a multipart/signed message, and nothing else', async () => {
    const found = await analyzeRaw(bytes(RAW_SIGNED));
    expect(found?.kind).toBe('signed');
    if (found?.kind !== 'signed') return;
    const signed = new TextDecoder().decode(found.signedBytes);
    expect(signed.startsWith('Content-Type: text/plain')).toBe(true);
    expect(signed).toContain('Voici les empreintes');
    expect(signed).not.toContain('BEGIN PGP SIGNATURE');
    expect(found.signature).toMatch(/^-----BEGIN PGP SIGNATURE-----/);
    const tampered = await analyzeRaw(bytes(RAW_TAMPERED));
    expect(tampered?.kind === 'signed' && new TextDecoder().decode(tampered.signedBytes)).toContain(
      '(modifié)',
    );
  });

  it('reads an inline encrypted body only when the block is the whole body', async () => {
    const block = '-----BEGIN PGP MESSAGE-----\n\nwcBMA0\n=abcd\n-----END PGP MESSAGE-----';
    const mail = (text: string) => `From: a@b.c\r\nContent-Type: text/plain\r\n\r\n${text}`;
    expect((await analyzeRaw(bytes(mail(block))))?.kind).toBe('inlineEncrypted');
    expect(await analyzeRaw(bytes(mail(`Voici ce qu'on m'a envoyé :\n\n${block}`)))).toBeNull();
  });

  it('calls a signed block in the middle of a message a partly signed one', async () => {
    const block =
      '-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\nbonjour\n-----BEGIN PGP SIGNATURE-----\n\nx\n-----END PGP SIGNATURE-----';
    const mail = `From: a@b.c\r\nContent-Type: text/plain\r\n\r\nIntro\n\n${block}\n\nPied`;
    expect((await analyzeRaw(bytes(mail)))?.kind).toBe('partlySigned');
  });

  it('returns null for an ordinary message', async () => {
    expect(await analyzeRaw(bytes('From: a@b.c\r\nContent-Type: text/plain\r\n\r\nbonjour'))).toBeNull();
  });
});

describe('deliveryAddresses', () => {
  it('reads the recipients from the headers, lower-cased, unfolded', () => {
    expect(deliveryAddresses(bytes(RAW_ENCRYPTED))).toEqual(['noe@gmail.test']);
    expect(
      deliveryAddresses(bytes('To: A <Ann@Example.org>,\r\n Bob@x.test\r\nDelivered-To: me@y.test\r\n\r\nx')),
    ).toEqual(['ann@example.org', 'bob@x.test', 'me@y.test']);
  });
});
