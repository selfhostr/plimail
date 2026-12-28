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
});

describe('Infomaniak, as measured in production on 2026-12-23 (names and positions only)', () => {
  // Measured: never at the top; two headers "mx.infomaniak.com" right under the Received "by mda-*.mail.infomaniak.ch",
  // a third lower, on every mail. The name of the Received line under the pair, the results and the order of the
  // lines below are ASSUMED (not measured).
  const trusted = 'mda-3-0422.mail.infomaniak.ch';
  const mda = `Received: from mx-01.mail.infomaniak.ch (mx-01.mail.infomaniak.ch [203.0.113.5]) by ${trusted} with LMTP id a1`;
  const group = [
    'Authentication-Results: mx.infomaniak.com; dkim=pass header.d=sender.com',
    'Authentication-Results: mx.infomaniak.com; dmarc=pass header.from=sender.com',
  ];
  const mx =
    'Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by mx-01.mail.infomaniak.ch with ESMTPS id 4';
  const lower = 'Authentication-Results: mx.infomaniak.com; spf=pass smtp.mailfrom=sender.com';
  const real = block(mda, ...group, mx, lower);

  it('the pair under the first Received line is read, the one lower is not', () => {
    expect(judge(real, 'anna@sender.com', trusted)).toMatchObject({ verified: true, reason: 'ok' });
  });

  it('attack: a forged header the sender wrote ends lower than the real ones, and is not read', () => {
    const forged = 'Authentication-Results: mx.infomaniak.com; dmarc=pass header.from=bank.com';
    expect(judge(block(mda, ...group, mx, lower, forged), 'ceo@bank.com', trusted).verified).toBe(false);
    // The real pair says fail: a pass lower down changes nothing.
    const failing = block(
      mda,
      'Authentication-Results: mx.infomaniak.com; dmarc=fail header.from=bank.com',
      mx,
      forged,
    );
    expect(judge(failing, 'ceo@bank.com', trusted)).toMatchObject({ verified: false, failed: true });
  });

  it("attack: Infomaniak wrote nothing and the sender wrote the header: the Received under it is not Infomaniak's", () => {
    const forged = 'Authentication-Results: mx.infomaniak.com; dmarc=pass header.from=bank.com';
    const b = block(
      mda,
      forged,
      'Received: from evil.test (evil.test [203.0.113.9]) by relay.example.com with ESMTP id 3',
    );
    expect(judge(b, 'ceo@bank.com', trusted)).toMatchObject({ verified: false, reason: 'no_receipt' });
    // The same header with no Received line under it at all.
    expect(judge(block(mda, forged), 'ceo@bank.com', trusted)).toMatchObject({
      verified: false,
      reason: 'no_receipt',
    });
  });

  it('attack: one header of the group not named like the operator, or a Received above of another host', () => {
    const odd = block(
      mda,
      group[0] as string,
      'Authentication-Results: mx.other.test; dmarc=pass header.from=sender.com',
      mx,
    );
    expect(judge(odd, 'anna@sender.com', trusted)).toMatchObject({ verified: false, reason: 'other_server' });
    const two = block('Received: from evil.test by relay.other.test with ESMTP id 3', mda, ...group, mx);
    expect(judge(two, 'anna@sender.com', trusted).verified).toBe(false);
  });

  it("attack: a header above the Received line, or none under it, is not the operator's place", () => {
    expect(judge(block(...group, mda, mx), 'anna@sender.com', trusted).verified).toBe(false);
    expect(judge(block(mda, mx, ...group), 'anna@sender.com', trusted).verified).toBe(false);
  });

  it('the alias is exact: only infomaniak.ch and infomaniak.com are one operator', () => {
    expect(sameServer('mx.infomaniak.com', trusted)).toBe(true);
    expect(sameServer('mx.infomaniak.com.evil.test', trusted)).toBe(false);
    expect(sameServer('mx.evil-infomaniak.com', trusted)).toBe(false);
    expect(sameServer('mx.infomaniak.net', trusted)).toBe(false);
    expect(sameServer('mx.infomaniak.com', 'mx.google.com')).toBe(false);
  });

  it('(assumed shape, older test) a plain server that names itself infomaniak.com is judged by its place only', () => {
    const b = block(
      'Authentication-Results: mail.infomaniak.com 1;',
      ' dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com',
      'Received: from relay.sender.com by smtp-1.infomaniak.com with ESMTPS id 5',
    );
    // An Infomaniak host at the top: the second-place rule asks for one Received line above, so not believed.
    expect(judge(b, 'anna@sender.com', 'smtp-1.infomaniak.com').verified).toBe(false);
  });
});

describe('a server that names itself by the recipient domain (as observed)', () => {
  // Observed: Received "by mailhost.example" (most), "by firme.example", "by studio.example", ...; the header
  // named "sg.firme.example" at the top. The results inside are assumed.
  const ar =
    'Authentication-Results: sg.firme.example; dkim=pass header.d=sender.com; dmarc=pass header.from=sender.com';
  const by = (host: string) =>
    `Received: from relay.sender.com (relay.sender.com [192.0.2.1]) by ${host} (Postfix) with ESMTPS id 4`;
  const known = ['firme.example', 'studio.example'];

  it('a Received by a host the server was seen to use is the server', () => {
    const b = block(ar, by('firme.example'));
    expect(
      judgeSender(stampOf(b, 'anna@sender.com'), { trusted: 'mailhost.example', junk: false, hosts: known }),
    ).toMatchObject({
      verified: true,
    });
    expect(
      judgeSender(stampOf(b, 'anna@sender.com'), { trusted: 'mailhost.example', junk: false }),
    ).toMatchObject({
      verified: false,
      reason: 'no_receipt',
    });
  });

  it('attack: a host the server never used is not it, and a header under the Received line is still not read', () => {
    const t = (b: string) =>
      judgeSender(stampOf(b, 'ceo@bank.ch'), { trusted: 'mailhost.example', junk: false, hosts: known });
    expect(t(block(ar.replace('sg.firme.example', 'mailhost.example'), by('evil.test')))).toMatchObject({
      reason: 'no_receipt',
    });
    expect(t(block(by('firme.example'), ar.replace('sender.com', 'bank.ch')))).toMatchObject({
      reason: 'not_top',
    });
  });
});

describe('SMTP AUTH in the header of the server (RFC 8601 section 2.7.4)', () => {
  // Shape from the RFC's own example (https://www.rfc-editor.org/rfc/rfc8601#section-2.7.4):
  // "auth=pass smtp.auth=client@c.example smtp.mailfrom=bob@b.example". What a given server writes is not observed.
  const trusted = 'mail.example.ch';
  const received =
    'Received: from [192.0.2.4] (unknown [192.0.2.4]) by mail.example.ch (Postfix) with ESMTPSA id 4';
  const ar = (...results: string[]) => `Authentication-Results: mail.example.ch; ${results.join('; ')}`;
  const j = (b: string, from = 'anna@example.ch') => judge(b, from, trusted);
  const mine = 'auth=pass smtp.auth=anna@example.ch smtp.mailfrom=anna@example.ch';

  it('auth=pass for exactly the From address, in the header at the top, is verified even when no dkim or dmarc passes', () => {
    expect(j(block(ar(mine, 'dkim=none', 'dmarc=none header.from=example.ch'), received))).toMatchObject({
      verified: true,
      reason: 'authenticated',
    });
    expect(j(block(ar(mine), received), 'Anna@Example.CH').verified).toBe(true);
    expect(j(block(ar('auth=pass smtp.auth="anna@example.ch"'), received)).verified).toBe(true);
  });

  it('attack: another account that authenticated on the same shared server, an alias, a bare login', () => {
    const eve = ar('auth=pass smtp.auth=eve@example.ch smtp.mailfrom=boss@example.ch');
    expect(j(block(eve, received), 'boss@example.ch')).toMatchObject({ verified: false, reason: 'no_pass' });
    expect(j(block(ar(mine), received), 'anna.l@example.ch').verified).toBe(false);
    expect(j(block(ar('auth=pass smtp.auth=anna'), received), 'anna').verified).toBe(false);
    expect(j(block(ar('auth=pass'), received)).verified).toBe(false);
  });

  it('attack: two AUTH results, a result that is no pass, an identity written twice', () => {
    expect(
      j(block(ar(mine, 'auth=pass smtp.auth=boss@example.ch'), received), 'boss@example.ch').verified,
    ).toBe(false);
    expect(j(block(ar(mine, 'auth=pass smtp.auth=boss@example.ch'), received)).verified).toBe(false);
    expect(j(block(ar('auth=fail smtp.auth=anna@example.ch'), received)).verified).toBe(false);
    expect(j(block(ar('auth=none smtp.auth=anna@example.ch'), received)).verified).toBe(false);
    expect(
      j(block(ar('auth=pass smtp.auth=eve@example.ch smtp.auth=anna@example.ch'), received)).verified,
    ).toBe(false);
    expect(
      j(
        block(
          ar(mine),
          `Authentication-Results: mail.example.ch; auth=pass smtp.auth=eve@example.ch`,
          received,
        ),
      ).verified,
    ).toBe(false);
  });

  it('attack: text the client chose in MAIL FROM, copied in quotes, cannot supply the pass or the identity', () => {
    const quoted = ar('spf=pass smtp.mailfrom="x; auth=pass smtp.auth=boss@bank.ch ;"@evil.test');
    expect(j(block(quoted, received), 'boss@bank.ch').verified).toBe(false);
    const inside = ar('auth=pass smtp.mailfrom="a smtp.auth=boss@bank.ch b"@evil.test');
    expect(j(block(inside, received), 'boss@bank.ch').verified).toBe(false);
    // Unquoted, the part that follows a ";" has no space to carry the identity.
    expect(
      j(block(ar('spf=pass smtp.mailfrom=x;auth=pass;smtp.auth=boss@bank.ch'), received), 'boss@bank.ch')
        .verified,
    ).toBe(false);
  });

  it('attack: a header under the Received line, or a failure of the server, is final', () => {
    expect(j(block(received, ar(mine))).verified).toBe(false);
    expect(j(block(ar(mine, 'dmarc=fail header.from=example.ch'), received))).toMatchObject({
      verified: false,
      failed: true,
    });
    expect(j(block(ar(mine, 'dkim=fail header.d=example.ch'), received)).verified).toBe(false);
  });

  it('spf=pass for the From address says nothing by itself', () => {
    expect(j(block(ar('spf=pass smtp.mailfrom=anna@example.ch'), received))).toMatchObject({
      verified: false,
      reason: 'no_pass',
    });
  });

  it('works in the group of an operator that writes in the second place', () => {
    const t = 'mda-3-0422.mail.infomaniak.ch';
    const mda = `Received: from smtp-3-9001.mail.infomaniak.ch by ${t} with LMTP id a1`;
    const smtp = 'Received: from [192.0.2.4] by smtp-3-9001.mail.infomaniak.ch with ESMTPSA id 4';
    const b = block(
      mda,
      'Authentication-Results: mx.infomaniak.com; auth=pass smtp.auth=anna@example.ch',
      smtp,
    );
    expect(judge(b, 'anna@example.ch', t)).toMatchObject({ verified: true, reason: 'authenticated' });
    expect(judge(b, 'boss@example.ch', t).verified).toBe(false);
  });
});

describe('a mail with no header, sent by a user of the server (Postfix: smtpd_sasl_authenticated_header)', () => {
  // Shape from the Postfix documentation (http://www.postfix.org/postconf.5.html#smtpd_sasl_authenticated_header):
  // "(Authenticated sender: <login>)" after the client comment. The rest of the line is ASSUMED, not observed.
  const trusted = 'mail.example.ch';
  const line = (mention: string, tail = 'by mail.example.ch (Postfix) with ESMTPSA id 4ABC') =>
    `Received: from [192.0.2.4] (unknown [192.0.2.4]) ${mention} ${tail}; Mon, 21 Dec 2026 08:00:00 +0000`;
  const mine = '(Authenticated sender: anna@example.ch)';
  const j = (b: string, from = 'anna@example.ch') => judge(b, from, trusted);

  it('one Received line by the server, the mention naming exactly the From address: verified', () => {
    expect(j(block(line(mine)))).toMatchObject({ verified: true, reason: 'authenticated' });
    expect(
      j(
        block(
          line(
            '(using TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits)) (No client certificate requested) ' +
              mine,
          ),
        ),
      ),
    ).toMatchObject({ verified: true });
    expect(j(block(line(mine)), 'Anna@Example.ch').verified).toBe(true);
  });

  it('attack: ESMTPSA alone, or the mention of somebody else, is not enough', () => {
    expect(j(block(line(''))).verified).toBe(false);
    expect(j(block(line('(Authenticated sender: boss@example.ch)')), 'anna@example.ch')).toMatchObject({
      verified: false,
      reason: 'no_header',
    });
    expect(j(block(line(mine)), 'boss@example.ch').verified).toBe(false);
    // An alias of the login is another address.
    expect(j(block(line(mine)), 'anna.l@example.ch').verified).toBe(false);
  });

  it('attack: text the client chose (HELO, reverse name) imitating the mention', () => {
    // The client comment is closed early and a mention follows; Postfix\' own " [ip]" ends up inside it.
    expect(
      j(
        block(
          'Received: from x (a) (Authenticated sender: boss@bank.ch [192.0.2.9]) by mail.example.ch (Postfix) with ESMTPSA id 4',
        ),
        'boss@bank.ch',
      ).verified,
    ).toBe(false);
    // The mention nested in another comment.
    expect(
      j(
        block(
          'Received: from x (unknown [192.0.2.9] (Authenticated sender: boss@bank.ch)) by mail.example.ch (Postfix) with ESMTPSA id 4',
        ),
        'boss@bank.ch',
      ).verified,
    ).toBe(false);
    expect(
      j(
        block(
          'Received: from x (unknown [192.0.2.9]) (note (Authenticated sender: boss@bank.ch)) by mail.example.ch (Postfix) with ESMTPSA id 4',
        ),
        'boss@bank.ch',
      ).verified,
    ).toBe(false);
    // A HELO name that holds a parenthesis, and two mentions.
    expect(
      j(
        block(
          'Received: from x(Authenticated (unknown [192.0.2.9]) by mail.example.ch (Postfix) with ESMTPSA id 4',
        ),
        'boss@bank.ch',
      ).verified,
    ).toBe(false);
    expect(
      j(
        block(line('(Authenticated sender: boss@bank.ch) (Authenticated sender: anna@example.ch)')),
        'anna@example.ch',
      ).verified,
    ).toBe(false);
    // An unbalanced comment.
    expect(j(block(line('(Authenticated sender: anna@example.ch')), 'anna@example.ch').verified).toBe(false);
  });

  it('attack: more than one Received line, a Received by another host, or no ESMTPSA', () => {
    expect(
      j(block(line(mine), 'Received: from relay.example.com by mx.other.test with ESMTP id 1')).verified,
    ).toBe(false);
    expect(j(block('Received: from a by relay.other.test with ESMTP id 1', line(mine))).verified).toBe(false);
    expect(j(block(line(mine, 'by mx.other.test (Postfix) with ESMTPSA id 4'))).verified).toBe(false);
    expect(j(block(line(mine, 'by mail.example.ch (Postfix) with ESMTP id 4'))).verified).toBe(false);
  });

  it('a header of the server wins: the mention is for mail without one', () => {
    const b = block('Authentication-Results: mail.example.ch; dmarc=fail header.from=example.ch', line(mine));
    expect(j(b)).toMatchObject({ verified: false, failed: true });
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

  it('dkim pass for a name beside the From domain is not aligned: both may be sold under one suffix', () => {
    const beside = judge(header('dkim=pass header.d=other.uk.com'), 'a@sender.uk.com', 'mail.example.ch');
    expect(beside).toMatchObject({ verified: false, reason: 'not_aligned' });
    expect(
      judge(header('dkim=pass header.d=sender.com'), 'a@news.sender.com', 'mail.example.ch').verified,
    ).toBe(true);
    // The server's own DMARC result needs no such care: it names the From domain itself.
    expect(
      judge(header('dmarc=pass header.from=sender.uk.com'), 'a@sender.uk.com', 'mail.example.ch').verified,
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

  it('keeps in Junk the failure the server reported', () => {
    const junk = (results: string) => judge(header(results), 'a@sender.com', 'mail.example.ch', true);
    expect(junk('dmarc=fail header.from=sender.com')).toEqual({
      verified: false,
      reason: 'junk',
      failed: true,
    });
    expect(junk('dmarc=none')).toEqual({ verified: false, reason: 'junk', failed: false });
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
