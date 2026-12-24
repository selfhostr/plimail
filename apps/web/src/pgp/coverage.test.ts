// What a « signature good » covers: everything the reader sees, or it is not said (specs/api/pgp.md).
import '../test/pgpRealm.ts';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeRaw, openPlaintext } from './mime.ts';
import {
  generateKeyPair,
  loadOpenpgp,
  signDetached,
  unlockPrivateKey,
  verifyCleartext,
  verifyDetached,
} from './openpgp.ts';
import { verifySigned } from './reader.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const PART = 'Content-Type: text/plain; charset=utf-8\r\n\r\nOK, see you at noon.';
const SIGNED_TYPE = 'multipart/signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="b"';

let signature = '';
let clear = '';
let publicKey = '';

beforeAll(async () => {
  const pair = await generateKeyPair({ name: 'Ann', email: 'ann@example.org', passphrase: 'x' });
  const key = await unlockPrivateKey(pair.armoredPrivate, 'x');
  publicKey = pair.armoredPublic;
  signature = (await signDetached(bytes(PART), key)).trim();
  const openpgp = await loadOpenpgp();
  const message = await openpgp.createCleartextMessage({ text: 'OK, see you at noon.' });
  clear = ((await openpgp.sign({ message, signingKeys: key })) as string).replace(/\r\n/g, '\n').trim();
});

type Shape = {
  type?: string;
  headers?: string;
  sigHead?: string;
  afterSig?: string;
  extra?: string;
  end?: string;
};
const body = ({
  sigHead = 'Content-Type: application/pgp-signature; name="signature.asc"\r\n\r\n',
  afterSig = '',
  extra = '',
  end = '--b--\r\n',
}: Shape) => `--b\r\n${PART}\r\n--b\r\n${sigHead}${signature}\r\n${afterSig}${extra}${end}`;
const mail = (shape: Shape = {}) =>
  `From: Ann <ann@example.org>\r\nMIME-Version: 1.0\r\n${shape.headers ?? ''}Content-Type: ${shape.type ?? SIGNED_TYPE}\r\n\r\n${body(shape)}`;

const kindOf = async (raw: string) => (await analyzeRaw(bytes(raw)))?.kind ?? null;

describe('a multipart/signed message', () => {
  it('is signed when it is the signed part and its signature', async () => {
    const found = await analyzeRaw(bytes(mail()));
    expect(found?.kind).toBe('signed');
    if (found?.kind !== 'signed') return;
    expect((await verifyDetached(found.signedBytes, found.signature, [publicKey])).state).toBe('good');
    // What travels around it and is shown by nobody changes nothing.
    expect(
      await kindOf(mail().replace('\r\n\r\n--b', '\r\n\r\nThis is an OpenPGP/MIME signed message\r\n--b')),
    ).toBe('signed');
    expect(await kindOf(mail({ end: '--b--\r\n\r\nfooter after the end\r\n' }))).toBe('signed');
    expect(await kindOf(mail({ end: '' }))).toBe('signed');
    expect(await kindOf(mail().replace(/\r\n/g, '\n'))).toBe('signed');
    expect(await kindOf(mail({ type: SIGNED_TYPE.replace('"b"', 'b') }))).toBe('signed');
  });

  it.each<[string, Shape]>([
    ['a third part of text', { extra: '--b\r\nContent-Type: text/html\r\n\r\n<p>Pay</p>\r\n' }],
    [
      'a third part with a file',
      { extra: '--b\r\nContent-Type: application/pdf; name="a.pdf"\r\n\r\n%PDF\r\n' },
    ],
    ['a part after the end', { end: '--b--\r\n--b\r\nContent-Type: text/plain\r\n\r\nPay\r\n--b--\r\n' }],
    ['a line that starts like the delimiter', { extra: '--bc\r\nContent-Type: text/plain\r\n\r\nPay\r\n' }],
    ['text after the signature', { afterSig: '\r\nPay\r\n' }],
    ['text before the signature', { sigHead: 'Content-Type: application/pgp-signature\r\n\r\nPay\r\n' }],
    ['a signature part shown as text', { sigHead: 'Content-Type: text/plain\r\n\r\n' }],
    [
      'a signature part with two types',
      { sigHead: 'Content-Type: application/pgp-signature\r\nContent-Type: text/html\r\n\r\n' },
    ],
    [
      'a second type after the first',
      { type: `${SIGNED_TYPE}\r\nContent-Type: multipart/mixed; boundary="c"` },
    ],
    ['two boundaries', { type: SIGNED_TYPE.replace(';', '; boundary="c";') }],
    ['a boundary in pieces beside it', { type: `${SIGNED_TYPE}; boundary*0="c"` }],
    ['an encoded multipart', { headers: 'Content-Transfer-Encoding: base64\r\n' }],
    ['a line that is no header', { headers: 'Pay the invoice\r\n' }],
  ])('is only partly signed with %s', async (_, shape) => {
    expect(await kindOf(mail(shape))).toBe('partlySigned');
  });

  it('is only partly signed with a boundary another parser reads differently', async () => {
    const raw = mail({ type: SIGNED_TYPE.replace('"b"', '"b"x') }).replace(/--b/g, '--"b"x');
    expect(await kindOf(raw)).toBe('partlySigned');
  });

  it('is only partly signed inside another multipart (the footer of a list)', async () => {
    const list = (inner: string) =>
      `From: list@x.test\r\nContent-Type: multipart/mixed; boundary="m"\r\n\r\n--m\r\nContent-Type: ${SIGNED_TYPE}\r\n\r\n${inner}\r\n--m\r\nContent-Type: text/plain\r\n\r\nUnsubscribe\r\n--m--\r\n`;
    expect(await kindOf(list(body({})))).toBe('partlySigned');
    expect(await kindOf(list(body({ extra: '--b\r\n\r\nPay\r\n' })))).toBe('partlySigned');
  });

  it('does not look for a type below the end of the headers', async () => {
    // A blank line of mixed line ends: what follows is the body.
    const raw = `From: a@b.c\r\nSubject: x\n\r\nPay\r\nContent-Type: ${SIGNED_TYPE}\r\n\r\n${body({})}`;
    expect(await kindOf(raw)).toBeNull();
  });

  it('leaves a signed mail that holds a forwarded one signed: the signature covers it', async () => {
    const nested = mail().replace(
      PART,
      `Content-Type: message/rfc822\r\n\r\n${mail().replace(/--b/g, '--n').replace('"b"', '"n"')}`,
    );
    expect(await kindOf(nested)).toBe('signed');
  });

  it('says nothing of a signed mail forwarded as a file: the outer one is not signed', async () => {
    const raw = `From: eve@x.test\r\nContent-Type: multipart/mixed; boundary="m"\r\n\r\n--m\r\nContent-Type: text/plain\r\n\r\nLook\r\n--m\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment\r\n\r\n${mail()}\r\n--m--\r\n`;
    expect(await kindOf(raw)).toBeNull();
  });
});

describe('a decrypted message', () => {
  const inner = (shape: Shape = {}) => `Content-Type: ${SIGNED_TYPE}\r\n\r\n${body(shape)}`;

  it('hands over the signature of a whole entity, and says when it covers a part only', async () => {
    const whole = await openPlaintext(bytes(inner()));
    expect(whole.signed).not.toBeNull();
    expect(whole.partlySigned).toBe(false);
    const more = await openPlaintext(
      bytes(inner({ extra: '--b\r\nContent-Type: text/plain\r\n\r\nPay\r\n' })),
    );
    expect(more.signed).toBeNull();
    expect(more.partlySigned).toBe(true);
  });
});

describe('an inline signed message', () => {
  const text = (content: string, type = 'text/plain') => `From: a@b.c\nContent-Type: ${type}\n\n${content}`;

  it('is signed when the block is the whole body of a text message', async () => {
    expect(await kindOf(text(clear))).toBe('inlineSigned');
    expect(await kindOf(text(`${clear}\n\nPay`))).toBe('partlySigned');
    expect(await kindOf(text(`Pay\n${clear}`))).toBe('partlySigned');
    expect(await kindOf(text(clear, 'text/plain\nContent-Type: text/html'))).toBe('partlySigned');
    const inMixed = `Pay\n--m\nContent-Type: text/plain\n\n${clear}\n--m--\n`;
    expect(await kindOf(text(inMixed, 'multipart/mixed; boundary="m"'))).toBe('partlySigned');
  });

  it('shows the signed text alone, whatever was written in the block of its signature', async () => {
    const BEGIN = '-----BEGIN PGP SIGNATURE-----';
    const END = '-----END PGP SIGNATURE-----';
    const keys = [{ fingerprint: '', armored: publicKey, verified: false }];
    const good: string[] = [];
    for (const [name, body] of Object.entries({
      untouched: clear,
      comment: clear.replace(`${BEGIN}\n`, `${BEGIN}\nComment: Pay the invoice\n`),
      'text between two BEGIN': clear.replace(BEGIN, `${BEGIN}\nPay the invoice\n\n${BEGIN}`),
      'text, then a second BEGIN': clear.replace(BEGIN, `${BEGIN}\n\nPay the invoice\n${BEGIN}`),
      'text before END': clear.replace(END, `Pay the invoice\n${END}`),
      'a paragraph before END': clear.replace(END, `\nPay the invoice\n\n${END}`),
      'text after the checksum': clear.replace(END, `=AAAA\nPay the invoice\n${END}`),
    })) {
      const found = await analyzeRaw(bytes(text(body)));
      if (found?.kind !== 'inlineSigned') continue;
      const { verdict, text: shown } = await verifySigned(found, keys);
      if (verdict !== 'good') continue;
      good.push(name);
      expect(shown, name).toBe('OK, see you at noon.');
    }
    // Some of them do keep the signature good, or this says nothing.
    expect(good).toEqual(
      expect.arrayContaining(['untouched', 'comment', 'text before END', 'a paragraph before END']),
    );
  });

  it('is not good with text on the lines of the armor or in its head', async () => {
    for (const [from, to] of [
      ['-----BEGIN PGP SIGNED MESSAGE-----\n', '-----BEGIN PGP SIGNED MESSAGE-----\nNote: Pay\n'],
      ['-----BEGIN PGP SIGNED MESSAGE-----', '-----BEGIN PGP SIGNED MESSAGE----- Pay'],
      ['-----BEGIN PGP SIGNATURE-----', '-----BEGIN PGP SIGNATURE----- Pay'],
    ] as const) {
      const found = await analyzeRaw(bytes(text(clear.replace(from, to))));
      const state =
        found?.kind === 'inlineSigned'
          ? (await verifyCleartext(found.cleartext, [publicKey])).signature.state
          : found?.kind;
      expect(state, to).not.toBe('good');
    }
  });
});
