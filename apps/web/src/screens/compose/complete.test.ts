// The pure parts of the complete composer: mailto links, recent recipients, the checks before sending,
// signatures, pasted HTML, file limits and reopened drafts.
import { afterEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { mentionsAttachment, preSendWarnings } from './checks.ts';
import { draftBody, emptyDraft, sendBody } from './draft.ts';
import {
  decodedSize,
  inlineImageBytes,
  pastedName,
  ReadCancelled,
  readDataUrl,
  roomLeft,
  safeFilename,
} from './files.ts';
import { parseMailto, textToParagraphs } from './mailto.ts';
import { cleanPastedHtml } from './paste.ts';
import { mergeSuggestions } from './Recipients.tsx';
import { matchRecents, RECENTS_MAX, readRecents, rememberRecipients } from './recents.ts';
import type { Body, Message } from './reply.ts';
import { pictureSource, restoreImageSources, savedDraftOf } from './savedDraft.ts';
import { signatureHasImage, signatureOf, signatureText } from './signature.ts';

describe('mailto links', () => {
  it('reads addresses, cc, bcc, subject and body', () => {
    const f = parseMailto(
      'mailto:a@x.test,Bob%20%3Cb@x.test%3E?cc=c@x.test&bcc=d@x.test;e@x.test&subject=Bonjour%20%C3%A0%20tous&body=Ligne%201%0D%0ALigne+2',
    );
    expect(f?.to).toEqual([
      { email: 'a@x.test', name: null },
      { email: 'b@x.test', name: 'Bob' },
    ]);
    expect(f?.cc.map((r) => r.email)).toEqual(['c@x.test']);
    expect(f?.bcc.map((r) => r.email)).toEqual(['d@x.test', 'e@x.test']);
    expect(f?.subject).toBe('Bonjour à tous');
    expect(f?.body).toBe('Ligne 1\nLigne 2');
  });

  it('keeps + in the address, ignores other headers, refuses other schemes', () => {
    expect(parseMailto('mailto:a+tag@x.test?from=evil@x.test&in-reply-to=x')?.to).toEqual([
      { email: 'a+tag@x.test', name: null },
    ]);
    expect(parseMailto('MAILTO:?to=z@x.test')?.to[0]?.email).toBe('z@x.test');
    expect(parseMailto('https://x.test')).toBeNull();
    expect(parseMailto('mailto:a@x.test?subject=a%0D%0Abcc:evil@x.test')?.subject).toBe('a bcc:evil@x.test');
  });

  it('turns the body into escaped paragraphs', () => {
    expect(textToParagraphs('<b>x</b>\n\ny')).toBe('<p>&#60;b&#62;x&#60;/b&#62;</p><p></p><p>y</p>');
  });
});

describe('recent recipients', () => {
  afterEach(() => localStorage.clear());

  it('puts the last sent first, without duplicates, at most 30', () => {
    rememberRecipients('u1', [{ email: 'a@x.test', name: 'A' }]);
    rememberRecipients('u1', [
      { email: 'B@x.test', name: null },
      { email: 'A@x.test', name: 'Anne' },
    ]);
    expect(readRecents('u1')).toEqual([
      { email: 'B@x.test', name: null },
      { email: 'A@x.test', name: 'Anne' },
    ]);
    rememberRecipients(
      'u1',
      Array.from({ length: 40 }, (_, i) => ({ email: `p${i}@x.test`, name: null })),
    );
    expect(readRecents('u1')).toHaveLength(RECENTS_MAX);
    // The next user of this browser is not offered them.
    expect(readRecents('u2')).toEqual([]);
    expect(readRecents(undefined)).toEqual([]);
  });

  it('survives garbage in storage', () => {
    localStorage.setItem('plimail.recipients.u1', '{nope');
    expect(readRecents('u1')).toEqual([]);
    localStorage.setItem('plimail.recipients.u1', JSON.stringify([{ email: 1 }, { email: 'ok@x.test' }]));
    expect(readRecents('u1')).toEqual([{ email: 'ok@x.test', name: null }]);
  });

  it('matches on a word of the name or anywhere in the address', () => {
    const list = [
      { email: 'sophie.martin@perso.test', name: 'Sophie Martin' },
      { email: 'marc@asso.test', name: 'Marc Dubois' },
    ];
    expect(matchRecents(list, 'mart').map((r) => r.email)).toEqual(['sophie.martin@perso.test']);
    expect(matchRecents(list, 'dub').map((r) => r.email)).toEqual(['marc@asso.test']);
    expect(matchRecents(list, '')).toHaveLength(2);
  });

  it('come before contacts, without the chosen ones nor duplicates', () => {
    const merged = mergeSuggestions(
      [{ email: 'a@x.test', name: 'A' }],
      [
        { email: 'A@x.test', name: 'A bis' },
        { email: 'b@x.test', name: null },
        { email: 'c@x.test', name: null },
      ],
      new Set(['c@x.test']),
    );
    expect(merged.map((m) => [m.email, m.recent])).toEqual([
      ['a@x.test', true],
      ['b@x.test', false],
    ]);
  });
});

describe('checks before sending', () => {
  it('finds a mention of a file in French, English and German', () => {
    for (const text of [
      'Voici le rapport ci-joint.',
      'Tu trouveras en pièce jointe le devis',
      'Je te joins le PDF',
      'Please see the attached file',
      'Details im Anhang',
    ]) {
      expect(mentionsAttachment(text), text).toBe(true);
    }
    expect(mentionsAttachment('Rejoint-nous demain')).toBe(false);
    expect(mentionsAttachment('> ci-joint le devis\nMerci !')).toBe(false);
  });

  it('warns for an empty subject and a missing file', () => {
    expect(preSendWarnings({ subject: ' ', text: 'ci-joint', attachments: 0, forwarded: 0 })).toEqual([
      'noSubject',
      'missingAttachment',
    ]);
    expect(preSendWarnings({ subject: 'Devis', text: 'ci-joint', attachments: 1, forwarded: 0 })).toEqual([]);
    expect(preSendWarnings({ subject: 'Devis', text: 'ci-joint', attachments: 0, forwarded: 1 })).toEqual([]);
    expect(preSendWarnings({ subject: 'Devis ci-joint', text: '', attachments: 0, forwarded: 0 })).toEqual([
      'missingAttachment',
    ]);
  });
});

describe('signatures', () => {
  const [perso, selfhostr] = fx.accounts;
  if (!perso || !selfhostr) throw new Error('fixtures');
  const alias = (id: string, signature: string | null) => ({
    id,
    account_id: selfhostr.id,
    name: 'Support',
    email: `${id}@selfhostr.test`,
    reply_to: null,
    signature,
    signature_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
  });
  const accounts = [
    { ...perso, signature: '<p>Noé</p>', signature_enabled: true, aliases: [] },
    {
      ...selfhostr,
      signature: '<p>Noé Martin<br>selfhostr</p><p><img src="/api/signature-images/x"></p>',
      signature_enabled: true,
      aliases: [alias('al1', '<p>Support</p>'), alias('al2', null)],
    },
  ];

  it("is the identity's, an alias inheriting the account's when it has none", () => {
    expect(signatureOf(accounts, `account:${perso.id}`)).toBe('<p>Noé</p>');
    expect(signatureOf(accounts, `alias:al1:${selfhostr.id}`)).toBe('<p>Support</p>');
    expect(signatureOf(accounts, `alias:al2:${selfhostr.id}`)).toContain('Noé Martin');
  });

  it('is none when the account has it turned off or empty', () => {
    const off = accounts.map((a) => ({ ...a, signature_enabled: false }));
    expect(signatureOf(off, `account:${perso.id}`)).toBeNull();
    const empty = accounts.map((a) => ({ ...a, signature: ' ' }));
    expect(signatureOf(empty, `account:${perso.id}`)).toBeNull();
  });

  it('reads as lines of text, its images noted', () => {
    const html = signatureOf(accounts, `account:${selfhostr.id}`) ?? '';
    expect(signatureText(html)).toBe('Noé Martin\nselfhostr');
    expect(signatureHasImage(html)).toBe(true);
    expect(signatureText('<p>a<script>x</script></p>')).toBe('ax');
  });

  it("asks the server for none unless it adds the identity's", () => {
    const d = { ...emptyDraft('account:a'), to: [{ email: 'x@x.test', name: null }] };
    expect(sendBody(d, 0)).not.toHaveProperty('editedSignature');
    expect(sendBody({ ...d, signature: 'off' }, 0).editedSignature).toBe('');
    expect(draftBody({ ...d, signature: 'inText' }).editedSignature).toBe('');
  });
});

describe('pasted HTML', () => {
  it('keeps text, links and data pictures, drops styles, classes, comments and scripts', () => {
    const out = cleanPastedHtml(
      '<!--StartFragment--><p class="MsoNormal" style="color:red"><span style="font-family:Calibri"><b>Gras</b></span> <a href="https://x.test" onclick="x()" target="_blank">lien</a><o:p></o:p></p><script>alert(1)</script><style>p{}</style><a href="javascript:alert(1)">js</a><img src="data:image/png;base64,AAAA" width="9"><img src="http://x.test/t.gif">',
    );
    expect(out).toBe(
      '<p><b>Gras</b> <a href="https://x.test">lien</a></p><a>js</a><img src="data:image/png;base64,AAAA">',
    );
  });
});

describe('pictures copied out of the reading frame', () => {
  it('are dropped, whatever the address form: sent, they would be broken images naming this server', () => {
    const out = cleanPastedHtml(
      '<p>a</p><img src="https://mail.example.test/api/mail/inline/abc123?s=sig"><img src="/api/mail/inline/abc123?s=sig"><img src="data:image/png;base64,AAAA">',
    );
    expect(out).toBe('<p>a</p><img src="data:image/png;base64,AAAA">');
  });
});

describe('file limits', () => {
  it('counts the decoded size and the data pictures of the text', () => {
    expect(decodedSize('AAAA')).toBe(3);
    expect(inlineImageBytes('<p><img src="data:image/png;base64,AAAAAAAA"></p><img src="https://x">')).toBe(
      6,
    );
    expect(roomLeft(25 * 1024 * 1024 + 1)).toBe(0);
  });

  it('names files as the server takes them', () => {
    expect(safeFilename('a/b\\c\u0001.pdf')).toBe('a_b_c_.pdf');
    expect(safeFilename('   ')).toBe('fichier');
    const long = `${'x'.repeat(300)}.pdf`;
    expect(safeFilename(long)).toHaveLength(200);
    expect(safeFilename(long).endsWith('.pdf')).toBe(true);
    expect(pastedName('image/jpeg', new Date(2026, 11, 2, 9, 5, 7))).toBe('image-20261202-090507.jpg');
  });

  it('reads a file with progress, and stops when cancelled', async () => {
    const seen: number[] = [];
    const url = await readDataUrl(new Blob(['hello'], { type: 'text/plain' }), (p) => seen.push(p));
    expect(url).toBe('data:text/plain;base64,aGVsbG8=');
    expect(seen.at(-1)).toBe(1);
    const controller = new AbortController();
    const pending = readDataUrl(new Blob(['x'.repeat(1000)]), () => {}, controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(ReadCancelled);
  });
});

describe('a draft reopened from Drafts', () => {
  const m = {
    id: fx.id(7900),
    uid: '77',
    folder: 'Drafts',
    account_id: 'acc',
    subject: 'Devis',
    from_email: 'noe@x.test',
    to_addresses: [{ name: 'Mathieu', email: 'm@x.test' }],
    cc_addresses: [{ name: '', email: 'c@x.test' }],
    in_reply_to: '<orig@x.test>',
    thread_references: '<root@x.test> <orig@x.test>',
  } as unknown as Message;
  const body = {
    html: '<p>Bonjour</p><img src="/api/mail/messages/abc/image?u=https%3A%2F%2Fcdn.x.test%2Flogo.png"><img src="/api/mail/messages/abc/image?u=javascript%3Ax">',
    text: 'Bonjour',
    bccAddresses: [{ name: '', email: 'b@x.test' }],
    attachments: [],
  } as unknown as Body;

  it('takes its recipients, subject, thread and copy, with the signature already in its text', () => {
    const d = savedDraftOf(m, body, 'account:acc', []);
    expect(d.to).toEqual([{ email: 'm@x.test', name: 'Mathieu' }]);
    expect(d.cc).toEqual([{ email: 'c@x.test', name: null }]);
    expect(d.bcc).toEqual([{ email: 'b@x.test', name: null }]);
    expect(d.subject).toBe('Devis');
    expect(d.reply).toEqual({ inReplyTo: '<orig@x.test>', references: '<root@x.test> <orig@x.test>' });
    expect(d.pointer).toEqual({ uid: 77, folder: 'Drafts', accountId: 'acc' });
    expect(d.signature).toBe('inText');
  });

  it('points its pictures back at their own address, never into the draft', () => {
    expect(restoreImageSources(body?.html ?? '')).toBe(
      '<p>Bonjour</p><img src="https://cdn.x.test/logo.png">',
    );
  });

  it('shows its remote pictures through the proxy when they show without asking, else only their place', () => {
    const own = 'https://cdn.x.test/logo.png';
    const proxied = '/api/mail/messages/abc/image?u=https%3A%2F%2Fcdn.x.test%2Flogo.png';
    const asked = savedDraftOf(m, body, 'account:acc', []);
    expect(asked.images).toBeUndefined();
    expect(pictureSource(asked.html, asked.images)(own)).toBeNull();
    const always = savedDraftOf(m, body, 'account:acc', [], true);
    expect(always.html).toBe(asked.html);
    expect(pictureSource(always.html, always.images)(own)).toBe(proxied);
    // Nothing but the proxy stands in for it, whatever a copy kept in this browser says.
    expect(pictureSource(always.html, { [own]: 'https://evil.test/x' })(own)).toBeNull();
    // What the user puts in the text afterwards is theirs to see.
    expect(pictureSource(always.html)('https://other.test/p.png')).toBe('https://other.test/p.png');
    expect(pictureSource('<img src="data:image/png;base64,AAAA">')('data:image/png;base64,AAAA')).toBe(
      'data:image/png;base64,AAAA',
    );
  });

  it('never keeps a picture addressed into the reading side: sent, it would be broken for the recipient', () => {
    const html =
      '<p>a</p><img src="/api/mail/inline/abc123?s=sig"><img src="https://x.test/p.png"><img src="data:image/png;base64,AAAA">';
    expect(restoreImageSources(html)).toBe(
      '<p>a</p><img src="https://x.test/p.png"><img src="data:image/png;base64,AAAA">',
    );
    expect(savedDraftOf(m, { ...body, html } as Body, 'account:acc', []).html).not.toContain(
      '/api/mail/inline',
    );
  });

  it('turns a text-only draft into escaped paragraphs', () => {
    const d = savedDraftOf(m, { ...body, html: null, text: 'a <b>\nb' } as Body, 'account:acc', []);
    expect(d.html).toBe('<p>a &#60;b&#62;</p><p>b</p>');
  });
});
