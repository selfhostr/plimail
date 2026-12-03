import { describe, expect, it } from 'vitest';
import type { Account } from '../app/api.ts';
import { defaultIdentity, type Identity, identitiesOf, identityLabel, identityOption } from './identities.ts';
import { JUMP_WINDOW_MS, type JumpKey, jumpStep } from './jump.ts';
import { moveId, sortAccounts, withOrder } from './order.ts';
import { ACCOUNT_COLORS, nextFreeColor, safeColor } from './palette.ts';
import { accountIdentity, aliasIdentity, replyIdentity } from './reply.ts';
import { accountUnread, totalUnread, type UnreadCounts, unreadText } from './unread.ts';

describe('colours', () => {
  it('lets only hex colours into a style', () => {
    expect(safeColor('#4F8CFF')).toBe('#4F8CFF');
    expect(safeColor('#abc')).toBe('#abc');
    expect(safeColor('red; background:url(x)')).toBe('#8a919c');
    expect(safeColor(null)).toBe('#8a919c');
  });

  it('offers the first colour nobody wears, and starts over when all are worn', () => {
    expect(nextFreeColor([])).toBe(ACCOUNT_COLORS[0]);
    expect(nextFreeColor(['#4F8CFF', '#e0634b'])).toBe(ACCOUNT_COLORS[2]);
    expect(ACCOUNT_COLORS).toContain(nextFreeColor([...ACCOUNT_COLORS]));
  });
});

describe('order', () => {
  const acc = (name: string, sort_order: number | null) => ({ id: name, name, sort_order });
  it('sorts by position, then by name, the unplaced last', () => {
    expect(sortAccounts([acc('b', 1), acc('z', null), acc('a', 1), acc('c', 0)]).map((a) => a.name)).toEqual([
      'c',
      'a',
      'b',
      'z',
    ]);
  });
  it('moves an id and leaves impossible moves alone', () => {
    expect(moveId(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveId(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveId(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveId(['a', 'b'], 1, 2)).toEqual(['a', 'b']);
    expect(moveId(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
  it('writes the new order into the accounts', () => {
    expect(withOrder([acc('a', 0), acc('b', 1)], ['b', 'a']).map((a) => a.sort_order)).toEqual([1, 0]);
  });
});

function counts(over: Partial<UnreadCounts> = {}): UnreadCounts {
  return {
    total: 9,
    byAccount: { a: 4, b: 5, c: null },
    snapshots: {},
    complete: true,
    snoozed: 0,
    scheduled: { pending: 0, attention: 0 },
    ...over,
  };
}
const snap = (known: boolean, stale: boolean) => ({
  totalCount: 10,
  revision: '1',
  attemptRevision: '1',
  observedAt: null,
  stale,
  known,
});

describe('unread counts', () => {
  it('is certain when the server says so, or says nothing against it', () => {
    expect(accountUnread(counts(), 'a')).toEqual({ state: 'certain', count: 4 });
    expect(accountUnread(counts({ snapshots: { a: snap(true, false) } }), 'a')).toEqual({
      state: 'certain',
      count: 4,
    });
  });
  it('is stale, with its number, when the snapshot is stale', () => {
    const u = accountUnread(counts({ snapshots: { a: snap(true, true) } }), 'a');
    expect(u).toEqual({ state: 'stale', count: 4 });
    expect(unreadText(u)).toBe('~4');
  });
  it('is unknown when the server never observed it, whatever number it carries', () => {
    expect(accountUnread(counts(), 'c')).toEqual({ state: 'unknown' });
    expect(accountUnread(counts({ snapshots: { a: snap(false, false) } }), 'a')).toEqual({
      state: 'unknown',
    });
    expect(accountUnread(undefined, 'a')).toEqual({ state: 'unknown' });
    expect(unreadText({ state: 'unknown' })).toBeNull();
  });
  it('says nothing for zero', () => {
    expect(unreadText({ state: 'certain', count: 0 })).toBeNull();
    expect(unreadText({ state: 'certain', count: 7 })).toBe('7');
  });
  it('gives a total only when every account behind it is certain', () => {
    expect(totalUnread(counts(), ['a', 'b'])).toBe(9);
    expect(totalUnread(counts(), ['a', 'b', 'c'])).toBeNull();
    expect(totalUnread(counts({ complete: false }), ['a', 'b'])).toBeNull();
    expect(totalUnread(counts({ snapshots: { b: snap(true, true) } }), ['a', 'b'])).toBeNull();
  });
});

describe('jump to an account', () => {
  const key = (k: string, over: Partial<JumpKey> = {}): JumpKey => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });
  it('jumps on g then a digit', () => {
    const armed = jumpStep({ armedAt: null }, key('g'), 1000);
    expect(armed.jump).toBeUndefined();
    expect(jumpStep(armed.state, key('3'), 1200).jump).toBe(3);
  });
  it('needs the g first, and a digit from 1 to 9', () => {
    expect(jumpStep({ armedAt: null }, key('3'), 0).jump).toBeUndefined();
    expect(jumpStep({ armedAt: 0 }, key('0'), 10).jump).toBeUndefined();
  });
  it('forgets the g after a pause, another key, or a modifier', () => {
    expect(jumpStep({ armedAt: 0 }, key('2'), JUMP_WINDOW_MS + 1).jump).toBeUndefined();
    const other = jumpStep({ armedAt: 0 }, key('j'), 10);
    expect(jumpStep(other.state, key('2'), 20).jump).toBeUndefined();
    expect(jumpStep({ armedAt: 0 }, key('2', { metaKey: true }), 10).jump).toBeUndefined();
    expect(jumpStep({ armedAt: 0 }, key('G', { shiftKey: true }), 10).state.armedAt).toBeNull();
  });
});

describe('the identity a reply goes out from', () => {
  const alias = { id: 'al1', email: 'factures@perso.test' };
  const accounts = [
    { id: 'p', email_address: 'noe@perso.test', aliases: [alias] },
    { id: 'g', email_address: 'noe@gmail.test', aliases: [] },
  ] as unknown as Account[];
  const mail = (account_id: string, to: string[], cc: string[] = []) => ({
    account_id,
    to_addresses: to.map((email) => ({ email })),
    cc_addresses: cc.map((email) => ({ email })),
  });

  it('is the alias the mail was addressed to', () => {
    expect(replyIdentity(mail('p', ['Factures@Perso.test']), accounts)).toBe(aliasIdentity('al1', 'p'));
    expect(replyIdentity(mail('p', ['x@y.test'], ['factures@perso.test']), accounts)).toBe(
      aliasIdentity('al1', 'p'),
    );
  });
  it('is the account the mail sits in when no alias was addressed (Bcc, list)', () => {
    expect(replyIdentity(mail('p', ['noe@perso.test']), accounts)).toBe(accountIdentity('p'));
    expect(replyIdentity(mail('g', ['list@x.test']), accounts)).toBe(accountIdentity('g'));
    expect(replyIdentity({ account_id: 'g', to_addresses: null, cc_addresses: null }, accounts)).toBe(
      accountIdentity('g'),
    );
  });
  it('never takes an alias of another account', () => {
    expect(replyIdentity(mail('g', ['factures@perso.test']), accounts)).toBe(accountIdentity('g'));
  });
  it('gives nothing for an unknown account, so the caller uses its default', () => {
    expect(replyIdentity(mail('zzz', ['noe@perso.test']), accounts)).toBeUndefined();
  });
});

describe('identities', () => {
  it('leaves out an account that is disabled, and words the menu line with the account name', () => {
    const accs = [
      {
        id: 'x',
        name: 'Off',
        sender_name: null,
        email_address: 'o@x.test',
        sort_order: 0,
        enabled: false,
        aliases: [],
      },
      {
        id: 'y',
        name: 'Pro',
        sender_name: 'Noé',
        email_address: 'p@x.test',
        sort_order: 1,
        enabled: true,
        aliases: [{ id: 'z', name: '', email: 'q@x.test', reply_to: null }],
      },
    ] as unknown as Account[];
    const ids = identitiesOf(accs);
    expect(ids.map((i) => i.value)).toEqual(['account:y', 'alias:z:y']);
    expect(ids.map(identityOption)).toEqual(['Pro · p@x.test', 'Pro · q@x.test']);
  });

  const accounts = [
    { id: 'b', name: 'Pro', sender_name: null, email_address: 'b@x.test', sort_order: 1, aliases: [] },
    {
      id: 'a',
      name: 'Perso',
      sender_name: 'Noé',
      email_address: 'a@x.test',
      sort_order: 0,
      aliases: [{ id: 'al', name: 'Factures', email: 'f@x.test', reply_to: 'r@x.test' }],
    },
  ] as unknown as Account[];

  it('lists each account address then its aliases, in the order of the left column', () => {
    expect(identitiesOf(accounts).map((i) => i.value)).toEqual(['account:a', 'alias:al:a', 'account:b']);
  });
  it('names an address with the sender name, else the account name', () => {
    const ids = identitiesOf(accounts);
    expect(ids.map((i) => i.name)).toEqual(['Noé', 'Factures', 'Pro']);
    expect(ids[1]?.replyTo).toBe('r@x.test');
    expect(identityLabel(ids[0] as Identity)).toBe('Noé <a@x.test>');
  });
  it('starts from the chosen default, or the first address when it is gone or unset', () => {
    const ids = identitiesOf(accounts);
    expect(defaultIdentity(ids, 'alias:al:a')?.email).toBe('f@x.test');
    expect(defaultIdentity(ids, 'alias:deleted:a')?.email).toBe('a@x.test');
    expect(defaultIdentity(ids, undefined)?.email).toBe('a@x.test');
    expect(defaultIdentity([], 'account:a')).toBeUndefined();
  });
});
