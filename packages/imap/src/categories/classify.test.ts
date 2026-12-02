import { describe, expect, it } from 'vitest';
import { rowFromEnvelope, rowFromHeaders } from '../sync/exec/rows.ts';
import {
  classifyCategory,
  headerCategory,
  headerFields,
  isMailCategory,
  recategorizeRow,
  socialDomainsOf,
} from './classify.ts';

const block = (...lines: string[]) => `${lines.join('\r\n')}\r\n\r\n`;
const fromHeaders = (...lines: string[]) => headerCategory(headerFields(block(...lines)));

describe('headerFields', () => {
  it('reads names lower-cased, joins folded lines, keeps the first occurrence and stops at the body', () => {
    const f = headerFields(
      'List-ID: <news.example>\r\nX-Mailer: Big\r\n  Mailchimp Sender\r\nX-Mailer: other\r\n\r\nList-Id: body\r\n',
    );
    expect(f.get('list-id')).toBe('<news.example>');
    expect(f.get('x-mailer')).toBe('Big Mailchimp Sender');
    expect(f.has('list-post')).toBe(false);
  });

  it('reads bytes as latin1 and skips a line without a colon', () => {
    const f = headerFields(Buffer.from('garbage line\r\nSubject: caf\xe9\r\n\r\n', 'latin1'));
    expect(f.get('subject')).toBe('café');
    expect(f.size).toBe(1);
  });
});

describe('headerCategory', () => {
  it('says nothing for a personal message', () => {
    expect(fromHeaders('From: Ann <ann@example.com>', 'Subject: lunch')).toBeNull();
  });

  it('files developer platform mail as automated even with list headers', () => {
    expect(
      fromHeaders(
        'From: GitHub <notifications@github.com>',
        'List-ID: <repo.github.com>',
        'X-GitHub-Reason: mention',
      ),
    ).toBe('automated');
    expect(fromHeaders('X-Sentry-Reply-To: x', 'Precedence: bulk')).toBe('automated');
  });

  it('files invitations and noreply senders as automated', () => {
    expect(fromHeaders('Content-Type: text/calendar; method=REQUEST')).toBe('automated');
    expect(fromHeaders('Content-Type: multipart/mixed; x=application/ics')).toBe('automated');
    expect(fromHeaders('From: Shop <no-reply@shop.example>', 'List-Unsubscribe: <mailto:u@x>')).toBe(
      'automated',
    );
    expect(fromHeaders('From: do.not.reply@bank.example')).toBe('automated');
  });

  it('does not take a display name for a noreply address', () => {
    expect(fromHeaders('From: No Reply Needed <person@company.example>')).toBeNull();
    expect(fromHeaders('From: "Ops" <ops-noreply-team@company.example>')).toBeNull();
  });

  it('files mailing lists and bulk mail as newsletters, before campaign headers', () => {
    expect(fromHeaders('List-Id: <a.example>')).toBe('newsletter');
    expect(fromHeaders('List-Post: <mailto:l@x>')).toBe('newsletter');
    expect(fromHeaders('Precedence: list')).toBe('newsletter');
    expect(fromHeaders('Precedence: BULK')).toBe('newsletter');
    expect(fromHeaders('List-Unsubscribe: <https://x>', 'X-Campaign-Id: 9')).toBe('newsletter');
  });

  it('files marketing platforms as promotions', () => {
    expect(fromHeaders('X-Mailchimp-Campaign-Id: 1')).toBe('promotion');
    expect(fromHeaders('X-HubSpot-Email-Id: 1')).toBe('promotion');
    expect(fromHeaders('X-Mailer: SendGrid')).toBe('promotion');
    expect(fromHeaders('Precedence: junk', 'X-Mailer: Thunderbird')).toBeNull();
  });

  it('files auto-submitted mail as automated, except "no"', () => {
    expect(fromHeaders('Auto-Submitted: auto-generated')).toBe('automated');
    expect(fromHeaders('Auto-Submitted: No')).toBeNull();
    expect(fromHeaders('Auto-Submitted:')).toBeNull();
  });
});

describe('classifyCategory', () => {
  const social = new Set(['friends.example', 'bob@pals.example']);

  it('puts the user social domains first, by exact domain or full address', () => {
    expect(
      classifyCategory({ fromEmail: 'Someone@Friends.example', headerCategory: 'newsletter' }, social),
    ).toBe('social');
    expect(classifyCategory({ fromEmail: 'bob@pals.example', headerCategory: null }, social)).toBe('social');
    expect(classifyCategory({ fromEmail: 'ann@pals.example', headerCategory: null }, social)).toBeNull();
    expect(
      classifyCategory({ fromEmail: 'a@mail.friends.example', headerCategory: null }, social),
    ).toBeNull();
  });

  it('files shipping carriers as automated before the headers say otherwise', () => {
    expect(classifyCategory({ fromEmail: 'track@ups.com', headerCategory: 'newsletter' }, new Set())).toBe(
      'automated',
    );
    expect(classifyCategory({ fromEmail: 'deals@amazon.com', headerCategory: 'promotion' }, new Set())).toBe(
      'promotion',
    );
  });

  it('leaves Primary as null', () => {
    expect(classifyCategory({ fromEmail: '', headerCategory: null }, social)).toBeNull();
  });
});

describe('recategorizeRow', () => {
  it('uses the social domains, then the bulk verdict', () => {
    const social = new Set(['friends.example']);
    expect(recategorizeRow({ fromEmail: 'x@friends.example', isBulk: true }, social)).toBe('social');
    expect(recategorizeRow({ fromEmail: 'x@shop.example', isBulk: true }, social)).toBe('newsletter');
    expect(recategorizeRow({ fromEmail: null, isBulk: null }, social)).toBeNull();
  });
});

describe('socialDomainsOf', () => {
  it('merges manual entries, built-in sets by name and fetched lists, lower-cased', () => {
    const d = socialDomainsOf([
      { source_type: 'manual', value: ' Club.Example ', resolved_domains: null },
      { source_type: 'builtin', value: 'developer_platforms', resolved_domains: null },
      { source_type: 'builtin', value: 'no_such_set', resolved_domains: null },
      { source_type: 'url', value: 'https://list.example', resolved_domains: ['A.example', ''] },
      { source_type: 'url', value: 'https://broken.example', resolved_domains: null },
    ]);
    expect(d.has('club.example')).toBe(true);
    expect(d.has('github.com')).toBe(true);
    expect(d.has('a.example')).toBe(true);
    expect(d.has('')).toBe(false);
  });
});

describe('isMailCategory', () => {
  it('knows the five categories only', () => {
    expect(['primary', 'newsletter', 'promotion', 'automated', 'social'].every(isMailCategory)).toBe(true);
    expect(isMailCategory('spam')).toBe(false);
    expect(isMailCategory(null)).toBe(false);
  });
});

describe('sync rows', () => {
  it('carry what the header block says about the category', () => {
    const msg = {
      seq: 1,
      uid: 7,
      flags: new Set<string>(),
      headers: Buffer.from(block('From: News <news@shop.example>', 'List-Id: <shop>', 'Subject: Sale')),
    };
    expect(rowFromHeaders(msg as never, false).headerCategory).toBe('newsletter');
    expect(
      rowFromEnvelope({ seq: 1, uid: 7, envelope: {} } as never, false).headerCategory ?? null,
    ).toBeNull();
  });
});
