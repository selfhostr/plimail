import { describe, expect, it } from 'vitest';
import { addressHash, judgeSender, sameServer, sealDigest, stampOf } from './senderAuth.ts';

const block = (...lines: string[]) => `${lines.join('\r\n')}\r\nSubject: x\r\n\r\nbody`;
const judge = (b: string, from: string, trusted: string | null, junk = false) =>
  judgeSender(stampOf(b, from), { trusted, junk });

describe('the headers the servers we know write', () => {
  it('Postfix with OpenDKIM and OpenDMARC: the header sits above the Received line', () => {
    const b = block(
      'Authentication-Results: mail.example.ch;',
      '\tdkim=pass (2048-bit key; unprotected) header.d=sender.com header.i=@sender.com header.b=abc;',
      '\tdmarc=pass (p=none dis=none) header.from=sender.com',
      'Received: from smtp.sender.com (smtp.sender.com [192.0.2.4])',
      '\tby mail.example.ch (Postfix) with ESMTPS id 4A1',
    );
    const stamp = stampOf(b, 'anna@sender.com');
    expect(stamp.receivedBy).toBe('mail.example.ch');
    expect(judge(b, 'anna@sender.com', 'mail.example.ch')).toMatchObject({ verified: true, reason: 'ok' });
  });

  it('rspamd and Stalwart: authserv-id, then dkim, spf and dmarc', () => {
    const b = block(
      'Authentication-Results: mx1.example.ch;',
      '\tdkim=pass header.d=sender.com header.s=sel;',
      '\tspf=pass smtp.mailfrom=sender.com;',
      '\tdmarc=pass header.from=sender.com',
      'Received: from out.sender.com ([192.0.2.9]) by mx1.example.ch with ESMTPS id 9',
    );
    expect(judge(b, 'anna@sender.com', 'mx1.example.ch').verified).toBe(true);
  });

  it('Exim and Dovecot write nothing by default: not verified, because there is no header', () => {
    const b = block('Received: from out.sender.com by mail.example.org with esmtps (Exim 4.97) id 1abc');
    expect(judge(b, 'anna@sender.com', 'mail.example.org')).toMatchObject({
      verified: false,
      reason: 'no_header',
    });
  });

  it('Google writes it under its own two Received lines, with the DKIM identity as header.i', () => {
    const b = block(
      'Delivered-To: me@gmail.com',
      'Received: by 2002:a17:906:1:b0:7a:8:1234 with SMTP id x1csp123; Mon, 21 Dec 2026 08:00:00 -0800 (PST)',
      'Received: from mail-sor-f41.google.com (mail-sor-f41.google.com. [209.85.220.41])',
      '        by mx.google.com with SMTPS id abc; Mon, 21 Dec 2026 08:00:00 -0800 (PST)',
      'ARC-Authentication-Results: i=1; mx.google.com; dkim=pass header.i=@evil.test; dmarc=pass header.from=evil.test',
      'Return-Path: <anna@sender.com>',
      'Authentication-Results: mx.google.com;',
      '       dkim=pass header.i=@sender.com header.s=s1 header.b=abc;',
      '       spf=pass (google.com: domain of anna@sender.com designates 192.0.2.4 as permitted sender) smtp.mailfrom=anna@sender.com;',
      '       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=sender.com',
    );
    expect(stampOf(b, 'anna@sender.com').receivedBy).toBe('mx.google.com');
    expect(judge(b, 'anna@sender.com', 'mx.google.com').verified).toBe(true);
  });

  it('Microsoft 365 writes no authserv-id: counted only on a Microsoft server', () => {
    const b = block(
      'Received: from AM9PR01MB1234.eurprd01.prod.exchangelabs.com (2603:10a6:20b::1)',
      ' by AM9PR01MB5678.eurprd01.prod.exchangelabs.com with HTTPS; Mon, 21 Dec 2026 16:00:00 +0000',
      'Authentication-Results: spf=pass (sender IP is 192.0.2.4) smtp.mailfrom=sender.com;',
      ' dkim=pass (signature was verified) header.d=sender.com;dmarc=pass action=none header.from=sender.com;compauth=pass reason=100',
    );
    expect(judge(b, 'anna@sender.com', 'AM9PR01MB5678.eurprd01.prod.exchangelabs.com').verified).toBe(true);
    // The same header on a server that is not Microsoft's is only text a sender wrote: it sits under a Received line.
    expect(judge(b, 'anna@sender.com', 'mail.example.ch')).toMatchObject({
      verified: false,
      reason: 'not_top',
    });
  });

  // Names observed in production on 2026-12-23 (a diagnostic of the running instance, names only): the topmost Received
  // of Infomaniak mail says "by mda-3-0422.mail.infomaniak.ch" and the first Authentication-Results is named
  // "mx.infomaniak.com". The results inside the header are assumed. This older test is an assumed shape (invented).
  it('Infomaniak: one header with its host, version number allowed (assumed shape)', () => {
    const b = block(
      'Authentication-Results: mail.infomaniak.com 1;',
      ' dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com',
      'Received: from relay.sender.com by smtp-1.infomaniak.com with ESMTPS id 5',
    );
    expect(judge(b, 'anna@sender.com', 'smtp-1.infomaniak.com').verified).toBe(true);
  });
});

describe('Infomaniak, as seen in production on 2026-12-23 (names only)', () => {
  const received =
    'Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by mda-3-0422.mail.infomaniak.ch with ESMTPS id 4';
  const ar =
    'Authentication-Results: mx.infomaniak.com; dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com';
  const trusted = 'mda-3-0422.mail.infomaniak.ch';

  it("the header named mx.infomaniak.com is the server's own, above the Received line", () => {
    expect(judge(block(ar, received), 'anna@sender.com', trusted)).toMatchObject({
      verified: true,
      reason: 'ok',
    });
  });

  it('attack: the name is no proof, whatever it is: a header under the Received line is not believed', () => {
    for (const id of [
      'mx.infomaniak.com',
      'mx.infomaniak.com.evil.test',
      'mx.infomaniak.net',
      'infomaniak.co.uk',
    ]) {
      const forged = ar.replace('mx.infomaniak.com', id);
      expect(judge(block(received, forged), 'anna@sender.com', trusted)).toMatchObject({
        verified: false,
        reason: 'not_top',
      });
    }
  });

  it('the alias is exact: only infomaniak.ch and infomaniak.com are one operator', () => {
    expect(sameServer('mx.infomaniak.com.evil.test', trusted)).toBe(false);
    expect(sameServer('mx.evil-infomaniak.com', trusted)).toBe(false);
    expect(sameServer('mx.infomaniak.net', trusted)).toBe(false);
    expect(sameServer('infomaniak.co.uk', trusted)).toBe(false);
  });

  it('attack: a second header written by the sender under the real one makes both doubtful', () => {
    const forged = 'Authentication-Results: mx.infomaniak.com; dmarc=pass header.from=bank.com';
    expect(judge(block(ar, received, forged), 'ceo@bank.com', trusted).verified).toBe(false);
    // The server's own header is the one at the top; the forged one beneath it is not read at all.
    expect(judge(block(ar, received, forged), 'anna@sender.com', trusted).verified).toBe(true);
  });

  it("the server names alone do not make two hosts one: another provider's host is not Infomaniak", () => {
    expect(sameServer('mda-3-0422.mail.infomaniak.ch', 'mx.infomaniak.com')).toBe(true);
    expect(sameServer('mx.infomaniak.com', 'mx.google.com')).toBe(false);
  });
});

describe('where the header sits (rule 3)', () => {
  const trusted = 'mailhost.example';
  const top =
    'Authentication-Results: sg.firme.example; dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com';
  const received =
    'Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by mailhost.example with ESMTPS id 4';
  const forged = 'Authentication-Results: mailhost.example; dmarc=pass header.from=bank.ch';

  // Names seen in production on 2026-12-23 (Received named by the recipient's domain, header "sg.firme.example").
  it('(a) a header at the top is believed whatever it is called, when the first Received names the server', () => {
    expect(judge(block(top, received), 'anna@sender.com', trusted)).toMatchObject({
      verified: true,
      reason: 'ok',
    });
  });

  it('attack: a server that writes no header lets a sender write one with its name: under the Received line it counts for nothing', () => {
    expect(judge(block(received, forged), 'ceo@bank.ch', trusted)).toMatchObject({
      verified: false,
      reason: 'not_top',
    });
    // Under the Received line of a mail the server did stamp: only the stamp at the top is read.
    expect(
      judge(
        block(received, forged, 'Received: from evil.test by relay.example with ESMTP'),
        'ceo@bank.ch',
        trusted,
      ),
    ).toMatchObject({
      verified: false,
      reason: 'not_top',
    });
  });

  it('attack: a header the sender put above everything because the server added no Received line', () => {
    const silent = block(
      forged,
      'Received: from evil.test (evil.test [203.0.113.9]) by relay.example.com with ESMTP id 3',
    );
    expect(judge(silent, 'ceo@bank.ch', trusted)).toMatchObject({ verified: false, reason: 'no_receipt' });
    expect(judge(block(forged, 'Subject: no Received line at all'), 'ceo@bank.ch', trusted)).toMatchObject({
      verified: false,
      reason: 'no_receipt',
    });
    // A first Received line that names no host (a number) is not the server's name either.
    expect(
      judge(block(forged, 'Received: by 2002:a17:906:1:b0:7a:8:1234 with SMTP id x'), 'ceo@bank.ch', trusted)
        .reason,
    ).toBe('no_receipt');
  });

  it('(d) a milter that writes below its own Received line (second place) is not believed: the risk of the no', () => {
    expect(judge(block(received, top), 'anna@sender.com', trusted)).toMatchObject({
      verified: false,
      reason: 'not_top',
    });
  });

  it('two milters at the top (DKIM, then DMARC) are read together', () => {
    const b = block(
      'Authentication-Results: mx.example.ch; dkim=pass header.d=sender.com',
      'Authentication-Results: mx.example.ch; dmarc=pass header.from=sender.com',
      received,
    );
    expect(judge(b, 'anna@sender.com', trusted).verified).toBe(true);
    const bad = block(
      'Authentication-Results: mx.example.ch; dkim=pass header.d=sender.com',
      'Authentication-Results: mx.example.ch; dmarc=fail header.from=sender.com',
      received,
    );
    expect(judge(bad, 'anna@sender.com', trusted)).toMatchObject({ verified: false, failed: true });
  });

  it('(b) a provider that removes forged headers keeps the name rule: Google below its own Received lines', () => {
    const g = block(
      'Received: by 2002:a17:906:1:b0:7a:8:1234 with SMTP id x1csp123; Mon, 21 Dec 2026 08:00:00 -0800 (PST)',
      'Received: from mail-sor-f41.google.com by mx.google.com with SMTPS id abc',
      'Authentication-Results: mx.google.com; dkim=pass header.i=@sender.com header.s=s1; dmarc=pass header.from=sender.com',
    );
    expect(judge(g, 'anna@sender.com', 'mx.google.com').verified).toBe(true);
    // Two headers naming it: one came with the mail.
    const two = block(
      ...g.split('\r\n').slice(0, 3),
      'Authentication-Results: mx.google.com; dmarc=pass header.from=bank.com',
    );
    expect(judge(two, 'ceo@bank.com', 'mx.google.com').verified).toBe(false);
    // The same layout on a server that is no known provider is not believed.
    expect(
      judge(g.replaceAll('mx.google.com', 'mx.example.net'), 'anna@sender.com', 'mx.example.net').verified,
    ).toBe(false);
  });
});

describe('what a sender can write in his own mail', () => {
  const real = [
    'Authentication-Results: mail.example.ch;',
    ' dkim=none; dmarc=fail header.from=sender.com',
    'Received: from evil.test ([203.0.113.9]) by mail.example.ch (Postfix) with ESMTP id 7',
  ];

  it('a pass under the real header is ignored: the first, from the server, says fail', () => {
    const b = block(
      ...real,
      'Authentication-Results: mail.example.ch; dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com',
    );
    expect(judge(b, 'boss@sender.com', 'mail.example.ch')).toMatchObject({ verified: false, failed: true });
  });

  it('a pass naming another server is not the server of the account', () => {
    const b = block(
      'Received: from evil.test by mail.example.ch with ESMTP id 7',
      'Authentication-Results: mx.attacker.test; dmarc=pass header.from=sender.com',
    );
    expect(judge(b, 'boss@sender.com', 'mail.example.ch')).toMatchObject({
      verified: false,
      reason: 'not_top',
    });
  });

  it('a header that was there before another host handed the mail over is not ours', () => {
    const b = block(
      'Received: from relay.other.test by mail.example.ch with ESMTP id 7',
      'Received: from evil.test by relay.other.test with ESMTP id 3',
      'Authentication-Results: mail.example.ch; dmarc=pass header.from=sender.com',
    );
    expect(judge(b, 'boss@sender.com', 'mail.example.ch').verified).toBe(false);
  });

  it("a second header of the same name under the Received line is not read: the one at the top is the server's", () => {
    const b = block(
      'Authentication-Results: mail.example.ch; dmarc=fail header.from=sender.com',
      'Received: from evil.test by mail.example.ch with ESMTP id 7',
      'Authentication-Results: mail.example.ch; dmarc=pass header.from=sender.com',
    );
    expect(judge(b, 'boss@sender.com', 'mail.example.ch')).toMatchObject({ verified: false, failed: true });
  });

  it('only the header block is read, never the body', () => {
    const b = `Received: from x by mail.example.ch with ESMTP id 7\r\nSubject: s\r\n\r\nAuthentication-Results: mail.example.ch; dmarc=pass header.from=sender.com`;
    expect(stampOf(b, 'a@sender.com').arCount).toBe(0);
  });
});

describe('text the sender chose, copied by the real server into its header', () => {
  const host = 'mx.example.ch';
  const received = `Received: from evil.test (evil.test [203.0.113.9]) by ${host} (Postfix) with ESMTP id 7`;
  const verdict = (ar: string[], from = 'ceo@bank.com') => judge(block(...ar, received), from, host);

  it('a ";" inside the quoted MAIL FROM does not start a result', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tdkim=none;',
      '\tspf=pass smtp.mailfrom="x; dkim=pass header.d=bank.com ; y"@evil.test;',
      '\tdmarc=fail header.from=bank.com',
    ]);
    expect(v.verified).toBe(false);
  });

  it('a dmarc=pass hidden in the quotes, before the real dmarc=fail', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tspf=pass smtp.mailfrom="x; dmarc=pass header.from=bank.com ; y"@evil.test;',
      '\tdmarc=fail header.from=bank.com',
    ]);
    expect(v).toMatchObject({ verified: false, failed: true });
  });

  it('header.d written inside a quoted identity is not read as a property', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tdkim=pass header.i="a header.d=bank.com b"@evil.test header.s=s1',
    ]);
    expect(v.verified).toBe(false);
  });

  it('an escaped quote does not close the string', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tspf=pass smtp.mailfrom="x\\"; dkim=pass header.d=bank.com; \\"y"@evil.test;',
      '\tdmarc=fail header.from=bank.com',
    ]);
    expect(v.verified).toBe(false);
  });

  it('a quote inside a comment does not open a string, a parenthesis inside a string does not open a comment', () => {
    const a = verdict([
      `Authentication-Results: ${host};`,
      '\tdkim=fail (a " in a comment) header.d=bank.com;',
      '\tdmarc=pass header.from=evil.test',
    ]);
    expect(a.verified).toBe(false);
    const b = verdict([
      `Authentication-Results: ${host};`,
      '\tspf=pass smtp.mailfrom="x(y"@evil.test; dkim=pass header.d=evil.test; dmarc=fail header.from=bank.com',
    ]);
    expect(b.verified).toBe(false);
  });

  it('an unclosed quote or parenthesis makes the whole header unreadable', () => {
    for (const tail of [
      'smtp.mailfrom="x@evil.test; dmarc=pass header.from=bank.com',
      'smtp.mailfrom=x (y; dmarc=pass header.from=bank.com',
    ]) {
      const v = verdict([`Authentication-Results: ${host};`, `\tspf=pass ${tail}`]);
      expect(v).toMatchObject({ verified: false, reason: 'unreadable' });
    }
  });

  it('a plain quoted address still reads', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tspf=pass smtp.mailfrom="anna"@bank.com;',
      '\tdmarc=pass header.from=bank.com',
    ]);
    expect(v.verified).toBe(true);
  });

  it('two different dmarc results in one header: not verified', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tdmarc=pass header.from=bank.com;',
      '\tdmarc=fail header.from=bank.com',
    ]);
    expect(v.verified).toBe(false);
  });

  it('a repeated header.d is no domain at all', () => {
    const v = verdict([
      `Authentication-Results: ${host};`,
      '\tdkim=pass header.d=bank.com header.d=bank.com',
    ]);
    expect(v.verified).toBe(false);
  });

  it('a comment cannot glue two words into a result', () => {
    const v = verdict([`Authentication-Results: ${host};`, '\tdkim=pass(x)header.d=bank.com']);
    expect(v.verified).toBe(false);
    const w = verdict([`Authentication-Results: ${host};`, '\tdkim=pass header.d=ban(x)k.com']);
    expect(w.verified).toBe(false);
  });
});

describe('the verdict', () => {
  const header = (rest: string) =>
    block(
      `Authentication-Results: mail.example.ch; ${rest}`,
      'Received: from a by mail.example.ch with ESMTP id 1',
    );

  it('dkim pass for a subdomain of the From organisation is aligned (relaxed)', () => {
    expect(
      judge(header('dkim=pass header.d=mail.sender.com'), 'a@sender.com', 'mail.example.ch').verified,
    ).toBe(true);
  });

  it('dkim pass for another domain is not aligned', () => {
    expect(
      judge(header('dkim=pass header.d=mailer.example.net'), 'a@sender.com', 'mail.example.ch'),
    ).toMatchObject({
      verified: false,
      reason: 'not_aligned',
    });
  });

  it('spf alone is not enough', () => {
    expect(
      judge(header('spf=pass smtp.mailfrom=sender.com'), 'a@sender.com', 'mail.example.ch'),
    ).toMatchObject({
      verified: false,
      reason: 'no_pass',
    });
  });

  it('dmarc pass for another header.from is not aligned', () => {
    expect(judge(header('dmarc=pass header.from=other.com'), 'a@sender.com', 'mail.example.ch').reason).toBe(
      'not_aligned',
    );
  });

  it('a failure is reported, so that nothing else turns it into a yes', () => {
    expect(
      judge(
        header('dkim=fail header.d=sender.com; dmarc=fail header.from=sender.com'),
        'a@sender.com',
        'mail.example.ch',
      ),
    ).toMatchObject({
      verified: false,
      failed: true,
    });
  });

  it('the Junk folder never, a server not yet known says unknown', () => {
    expect(
      judge(header('dmarc=pass header.from=sender.com'), 'a@sender.com', 'mail.example.ch', true),
    ).toMatchObject({
      verified: false,
      reason: 'junk',
    });
    expect(judge(header('dmarc=pass header.from=sender.com'), 'a@sender.com', null)).toMatchObject({
      verified: null,
      reason: 'unknown_server',
    });
  });

  it('the server name matches by registrable domain too', () => {
    expect(
      judge(header('dmarc=pass header.from=sender.com'), 'a@sender.com', 'imap.example.ch').verified,
    ).toBe(true);
    expect(
      judge(header('dmarc=pass header.from=sender.com'), 'a@sender.com', 'imap.example.com').verified,
    ).toBe(false);
  });
});

describe('the seal digest', () => {
  const m = {
    messageId: '<abc@example.ch>',
    from: 'Anna@Example.ch',
    to: ['bob@example.ch'],
    cc: ['carl@example.ch'],
    date: '2026-12-21T08:00:00.400Z',
    subject: 'Plan  du jour',
  };
  it('is the same for the sent mail and the received one, whatever the case and the order', () => {
    expect(
      sealDigest({
        ...m,
        messageId: 'abc@example.ch',
        from: 'anna@example.ch',
        subject: 'Plan du jour',
        date: '2026-12-21T08:00:00.000Z',
      }),
    ).toBe(sealDigest(m));
    expect(sealDigest({ ...m, to: ['b@x.ch', 'a@x.ch'] })).toBe(
      sealDigest({ ...m, to: ['a@x.ch', 'b@x.ch'] }),
    );
  });
  it('changes with the sender, a recipient, the subject or the date', () => {
    const base = sealDigest(m);
    for (const change of [
      { from: 'eve@example.ch' },
      { to: ['eve@example.ch'] },
      { subject: 'Autre' },
      { date: '2026-12-21T08:00:05Z' },
    ])
      expect(sealDigest({ ...m, ...change })).not.toBe(base);
  });
  it('hashes an address in lower case', () => {
    expect(addressHash(' Bob@Example.ch ')).toBe(addressHash('bob@example.ch'));
  });
});
