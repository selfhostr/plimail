import '../test/pgpRealm.ts';
import { generateKey, readPrivateKey } from 'openpgp';
import { beforeAll, describe, expect, it } from 'vitest';
import { type ComposeDraft, emptyDraft } from '../screens/compose/draft.ts';
import { analyzeRaw, openPlaintext } from './mime.ts';
import { decryptArmored, generateKeyPair, unlockPrivateKey, verifyDetached } from './openpgp.ts';
import { PGP_MAX_ATTACHMENT_BYTES, PgpSendError, pgpSendBody } from './send.ts';

let me: { armoredPublic: string; armoredPrivate: string };
let bob: { publicKey: string; privateKey: string };
let signing: Awaited<ReturnType<typeof unlockPrivateKey>>;

beforeAll(async () => {
  const pair = await generateKeyPair({ name: 'Noé', email: 'noe@example.org', passphrase: 'phrase longue' });
  me = pair;
  signing = await unlockPrivateKey(pair.armoredPrivate, 'phrase longue');
  bob = await generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: [{ email: 'bob@example.net' }],
    format: 'armored',
  });
}, 30_000);

const draft = (over: Partial<ComposeDraft> = {}): ComposeDraft => ({
  ...emptyDraft('account:11111111-1111-4111-8111-111111111111'),
  to: [{ email: 'bob@example.net', name: 'Bob' }],
  subject: 'Rendez-vous secret',
  html: '<p>Le <b>code</b> est 1234.</p>',
  text: 'Le code est 1234.',
  ...over,
});

const base = {
  fromName: 'Noé',
  fromEmail: 'noe@example.org',
  signatureHtml: null,
  ownPublic: null as string | null,
  signingKey: null,
  recipientKeys: new Map<string, string[]>(),
};

describe('an encrypted message', () => {
  const opts = () => ({
    ...base,
    sign: true,
    encrypt: true,
    ownPublic: me.armoredPublic,
    signingKey: signing,
    recipientKeys: new Map([['bob@example.net', [bob.publicKey]]]),
  });

  it('leaves nothing of the text in the clear: the body, quote and files are inside the ciphertext', async () => {
    const d = draft({
      reply: { quotedBody: '\n> Bonjour de Bob', quotedBodyHtml: '<blockquote>Bonjour de Bob</blockquote>' },
      attachments: [
        { id: 'a', filename: 'plan.txt', contentType: 'text/plain', size: 4, content: btoa('plan') },
      ],
    });
    const body = await pgpSendBody(d, 10, opts());
    const json = JSON.stringify(body);
    expect(body.pgp).toEqual({ encrypted: expect.stringContaining('BEGIN PGP MESSAGE') });
    for (const secret of ['1234', 'Bonjour de Bob', 'plan.txt', 'cGxhbg=='])
      expect(json).not.toContain(secret);
    expect(body).toMatchObject({
      to: ['Bob <bob@example.net>'],
      subject: 'Rendez-vous secret',
      undoSeconds: 10,
      body: '',
    });
    expect(body.attachments).toBeUndefined();
    expect(body.quotedBody).toBeUndefined();
  });

  it('is readable by the recipient and by the sender, and signed by the sender', async () => {
    const body = await pgpSendBody(
      draft({
        attachments: [
          { id: 'a', filename: 'plan.txt', contentType: 'text/plain', size: 4, content: btoa('plan') },
        ],
      }),
      0,
      opts(),
    );
    const armored = (body.pgp as { encrypted: string }).encrypted;
    const bobKey = await readPrivateKey({ armoredKey: bob.privateKey });
    const read = await decryptArmored(armored, {
      decryptionKey: bobKey,
      verificationArmored: [me.armoredPublic],
    });
    expect(read.signature.state).toBe('good');
    const opened = await openPlaintext(read.data);
    expect(opened.text).toContain('Le code est 1234.');
    expect(opened.subject).toBe('Rendez-vous secret');
    expect(opened.attachments.map((a) => [a.filename, new TextDecoder().decode(a.bytes)])).toEqual([
      ['plan.txt', 'plan'],
    ]);
    // the Sent copy
    const mine = await decryptArmored(armored, { decryptionKey: signing });
    expect(new TextDecoder().decode(mine.data)).toContain('protected-headers="v1"');
  });

  it('hides whose keys it is encrypted to when there is a Bcc', async () => {
    const d = draft({
      bcc: [{ email: 'bob@example.net', name: null }],
      to: [{ email: 'bob@example.net', name: null }],
    });
    const armored = ((await pgpSendBody(d, 0, opts())).pgp as { encrypted: string }).encrypted;
    const { encryptionKeyIds, WILDCARD_KEY_ID } = await import('./openpgp.ts');
    expect(await encryptionKeyIds(armored)).toEqual([WILDCARD_KEY_ID, WILDCARD_KEY_ID]);
  });

  it('refuses, and sends nothing, when a recipient has no key, the sender has none, or files would stay in the clear', async () => {
    const missing = draft({
      to: [
        { email: 'bob@example.net', name: null },
        { email: 'carl@example.net', name: null },
      ],
    });
    await expect(pgpSendBody(missing, 0, opts())).rejects.toMatchObject({ code: 'missingKeys' });
    await expect(pgpSendBody(draft(), 0, { ...opts(), ownPublic: null })).rejects.toMatchObject({
      code: 'noOwnKey',
    });
    const forwarded = draft({ reply: { forwardedAttachments: [{ messageId: 'm', part: '2' }] } });
    await expect(pgpSendBody(forwarded, 0, opts())).rejects.toMatchObject({ code: 'forwarded' });
    // The inline images of a quoted original are no files: the reply goes, encrypted, without them.
    const quoted = draft({
      reply: {
        quotedBodyHtml: '<blockquote><p>Bonjour</p><img src="cid:logo@x" alt="logo"></blockquote>',
        forwardedAttachments: [{ messageId: 'm', part: '1.2', contentId: 'logo@x' }],
      },
    });
    const sent = await pgpSendBody(quoted, 0, opts());
    expect(sent).not.toHaveProperty('forwardedAttachments');
    const big = draft({
      attachments: [
        { id: 'a', filename: 'x', contentType: 'a/b', size: PGP_MAX_ATTACHMENT_BYTES + 1, content: '' },
      ],
    });
    await expect(pgpSendBody(big, 0, opts())).rejects.toBeInstanceOf(PgpSendError);
    await expect(pgpSendBody(draft(), 0, { ...opts(), sign: true, signingKey: null })).rejects.toMatchObject({
      code: 'noSigningKey',
    });
  });
});

describe('a signed message', () => {
  it('carries the entity as it was signed, and the signature verifies over exactly those bytes', async () => {
    const body = await pgpSendBody(draft(), 0, { ...base, sign: true, encrypt: false, signingKey: signing });
    const { content, signature } = (body.pgp as { signed: { content: string; signature: string } }).signed;
    expect(body.body).toBe('');
    const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
    expect(await verifyDetached(bytes, signature, [me.armoredPublic])).toMatchObject({ state: 'good' });
    // one changed byte, and it no longer verifies
    const changed = bytes.slice();
    changed[changed.length - 3] = changed[changed.length - 3] === 65 ? 66 : 65;
    expect((await verifyDetached(changed, signature, [me.armoredPublic])).state).toBe('bad');
    // the entity is what a reader opens
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('Content-Type: multipart/mixed');
    expect(text.endsWith('\r\n')).toBe(false);
    // laid out as the server does (apps/api/src/send/pgpMime.ts), a reader finds it and the signature holds
    const raw = [
      'From: a@b.c',
      'MIME-Version: 1.0',
      'Content-Type: multipart/signed; protocol="application/pgp-signature";',
      ' micalg=pgp-sha256; boundary="BND"',
      '',
      'This is an OpenPGP/MIME signed message (RFC 4880 and 3156)',
      '--BND',
      `${text}`,
      '--BND',
      'Content-Type: application/pgp-signature; name="signature.asc"',
      '',
      signature.replace(/\r?\n/g, '\r\n'),
      '--BND--',
      '',
    ].join('\r\n');
    const found = await analyzeRaw(new TextEncoder().encode(raw));
    expect(found?.kind).toBe('signed');
    if (found?.kind !== 'signed') return;
    expect(await verifyDetached(found.signedBytes, found.signature, [me.armoredPublic])).toMatchObject({
      state: 'good',
    });
  });
});
