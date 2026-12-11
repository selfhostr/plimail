import { describe, expect, it } from 'vitest';
import type { Identity } from '../../accounts/identities.ts';
import { boxOf, pickSender } from './sender.ts';

const id = (accountId: string, alias?: string): Identity => ({
  value: alias ? `alias:${alias}:${accountId}` : `account:${accountId}`,
  accountId,
  ...(alias ? { aliasId: alias } : {}),
  accountName: accountId,
  name: accountId,
  email: `${alias ?? 'me'}@${accountId}.test`,
  replyTo: null,
  primary: !alias,
});

const perso = id('perso');
const hello = id('hello');
const helloSales = id('hello', 'sales');
const gmail = id('gmail');
const identities = [perso, hello, helloSales, gmail];

describe('boxOf', () => {
  it('is the account of a mailbox of one account', () => {
    expect(boxOf('/mail/hello/INBOX')).toBe('hello');
    expect(boxOf('/mail/hello/Archive%2F2026')).toBe('hello');
    expect(boxOf('/mail/a%20b/INBOX')).toBe('a b');
  });

  it('is none in the unified views and elsewhere', () => {
    expect(boxOf('/mail')).toBeUndefined();
    expect(boxOf('/mail/snoozed')).toBeUndefined();
    expect(boxOf('/mail/label/Travail')).toBeUndefined();
    expect(boxOf('/calendar')).toBeUndefined();
    expect(boxOf('/mail/%E0%A4%A/INBOX')).toBeUndefined();
  });
});

describe('pickSender', () => {
  it('writes from the mailbox it is opened in, before the default sender', () => {
    expect(pickSender({ identities, box: 'hello', pref: gmail.value })).toBe(hello.value);
  });

  it('keeps the default sender when it is an alias of that mailbox', () => {
    expect(pickSender({ identities, box: 'hello', pref: helloSales.value })).toBe(helloSales.value);
  });

  it('answers from the account the mail was addressed to, before the mailbox on screen', () => {
    expect(pickSender({ identities, reply: gmail.value, box: 'hello', pref: perso.value })).toBe(gmail.value);
  });

  it('falls back to the mailbox, then the default sender, then the first account', () => {
    expect(pickSender({ identities, reply: 'account:gone', box: 'hello' })).toBe(hello.value);
    expect(pickSender({ identities, box: 'gone', pref: gmail.value })).toBe(gmail.value);
    expect(pickSender({ identities, pref: gmail.value })).toBe(gmail.value);
    expect(pickSender({ identities, pref: 'account:gone' })).toBe(perso.value);
    expect(pickSender({ identities: [] })).toBeUndefined();
  });
});
