import '../test/pgpRealm.ts';
import { describe, expect, it } from 'vitest';
import { type ComposeDraft, emptyDraft } from '../screens/compose/draft.ts';
import type { Message } from '../screens/compose/reply.ts';
import { openedDraft, sealedDraftBody } from './draft.ts';
import { openPlaintext } from './mime.ts';
import { decryptArmored, generateKeyPair, unlockPrivateKey } from './openpgp.ts';

const m = {
  uid: '9',
  folder: 'Drafts',
  account_id: 'acc',
  subject: 'S',
  to_addresses: [{ name: '', email: 'ann@x.test' }],
  cc_addresses: [],
} as unknown as Message;

const draft: ComposeDraft = {
  ...emptyDraft('account:acc'),
  to: [{ email: 'ann@x.test', name: 'Ann' }],
  bcc: [{ email: 'secret@x.test', name: null }],
  subject: 'S',
  html: '<p>Code <img src="https://t.test/a.png"></p>',
  text: 'Code',
  attachments: [{ id: 'a', filename: 'n.txt', contentType: 'text/plain', size: 2, content: 'b2s=' }],
  reply: {
    inReplyTo: '<o@x>',
    quotedBodyHtml: '<p>Q</p>',
    forwardedAttachments: [{ messageId: 'mid', part: '2', filename: 'f.pdf', size: 3 }],
    handled: { messageId: 'mid', kind: 'forward' },
  },
  pointer: { uid: 8, folder: 'Drafts', accountId: 'acc', encrypted: true },
  priority: 'high',
  sign: true,
  encrypt: true,
};

const opened = (json: unknown) => ({
  text: 'texte',
  subject: null,
  signed: null,
  partlySigned: false,
  attachments: [
    {
      filename: 'plimail-draft.json',
      mimeType: 'application/json',
      bytes: new TextEncoder().encode(typeof json === 'string' ? json : JSON.stringify(json)),
    },
  ],
});

describe('an encrypted draft', () => {
  it('comes back whole, with nothing but the visible headers beside the ciphertext', async () => {
    const pair = await generateKeyPair({ name: 'Me', email: 'me@x.test', passphrase: 'x' });
    const body = await sealedDraftBody(draft, pair.armoredPublic);
    const { pgp, ...clear } = body;
    expect(clear).toEqual({
      accountId: 'acc',
      to: ['Ann <ann@x.test>'],
      cc: [],
      subject: 'S',
      inReplyTo: '<o@x>',
      existingUid: 8,
      existingFolder: 'Drafts',
      existingAccountId: 'acc',
      existingEncrypted: true,
    });
    const key = await unlockPrivateKey(pair.armoredPrivate, 'x');
    const { data } = await decryptArmored((pgp as { encrypted: string }).encrypted, { decryptionKey: key });
    const back = openedDraft(m, await openPlaintext(data), 'account:other', ['account:acc']);
    expect(back).toEqual({
      ...draft,
      attachments: [{ ...draft.attachments[0], id: expect.any(String) }],
      pointer: { uid: 9, folder: 'Drafts', accountId: 'acc', encrypted: true },
    });
  });

  it('takes only what it knows from the file, and only an identity of the user', () => {
    const back = openedDraft(
      m,
      opened({
        v: 1,
        draft: {
          from: 'account:stranger',
          to: ['x', { email: 3 }, { email: 'b@x.test' }],
          html: { evil: true },
          attachments: [
            { filename: '../a', content: 'not base64!' },
            { filename: '../b', content: 'b2s=' },
          ],
          images: { 'https://t.test/a.png': 'https://evil.test' },
          reply: { handled: { messageId: 'x', kind: 'delete' }, other: 1 },
          encrypt: false,
          pointer: { uid: 1, folder: 'INBOX', accountId: 'z' },
        },
      }),
      'account:acc',
      ['account:acc'],
    );
    expect(back).toMatchObject({
      from: 'account:acc',
      to: [{ email: 'b@x.test', name: null }],
      html: '',
      attachments: [{ filename: '.._b', size: 2 }],
      reply: {},
      encrypt: true,
      pointer: { uid: 9, folder: 'Drafts', accountId: 'acc' },
    });
    expect(back.images).toBeUndefined();
  });

  it('opens one of another program, or a damaged one, by its text', () => {
    for (const json of ['{', { v: 1 }, []]) {
      const back = openedDraft(m, opened(json), 'account:acc', ['account:acc']);
      expect(back).toMatchObject({ html: '<p>texte</p>', subject: 'S', encrypt: true });
    }
  });
});
