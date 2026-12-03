import { describe, expect, it } from 'vitest';
import { fromFilterRules, toFilterRules, validateFilterRules } from './filterRules.ts';
import { generateScript } from './generate.ts';
import { fromInboxRule } from './inboxRules.ts';
import { readScript } from './parse.ts';

const folders = { trash: 'Trash', archive: 'Archive' };

describe('fromInboxRule', () => {
  it('turns a Plimail inbox rule into Sieve actions in the order they must run', () => {
    expect(
      fromInboxRule(
        {
          name: 'Newsletters',
          conditionLogic: 'OR',
          conditions: [
            { field: 'from', operator: 'ends_with', value: '@news.example' },
            { field: 'header', operator: 'contains', value: 'list', headerName: 'List-Id' },
          ],
          actions: [
            { type: 'move', value: ' News ' },
            { type: 'forward', value: 'me@other.example' },
            { type: 'mark_read', value: '' },
            { type: 'set_category', value: 'newsletter' },
            { type: 'archive', value: '' },
          ],
          stopProcessing: false,
        },
        folders,
      ),
    ).toEqual({
      ok: true,
      dropped: ['set_category'],
      rule: {
        name: 'Newsletters',
        logic: 'any',
        conditions: [
          { field: 'from', operator: 'ends_with', value: '@news.example' },
          { field: 'header', operator: 'contains', value: 'list', headerName: 'list-id' },
        ],
        actions: [
          { type: 'addflag', flag: '\\Seen' },
          { type: 'redirect', address: 'me@other.example', copy: true },
          { type: 'fileinto', folder: 'News' },
        ],
        // a destination ends the list, as Plimail keeps the first one
        stop: true,
      },
    });
  });

  it('maps delete and archive to their folders, star to \\Flagged', () => {
    const out = fromInboxRule(
      {
        conditions: [{ field: 'subject', operator: 'contains', value: 'x' }],
        actions: [
          { type: 'star', value: '' },
          { type: 'delete', value: '' },
        ],
      },
      folders,
    );
    expect(out).toMatchObject({
      ok: true,
      rule: {
        actions: [
          { type: 'addflag', flag: '\\Flagged' },
          { type: 'fileinto', folder: 'Trash' },
        ],
      },
    });
  });

  it('leaves out a rule it cannot carry whole', () => {
    const base = {
      conditions: [{ field: 'subject', operator: 'contains', value: 'x' }],
      actions: [{ type: 'mark_read', value: '' }],
    };
    expect(fromInboxRule({ ...base, enabled: false }, folders)).toMatchObject({
      ok: false,
      reason: 'disabled',
    });
    expect(fromInboxRule({ ...base, conditions: [] }, folders)).toMatchObject({
      ok: false,
      reason: 'no_condition',
    });
    for (const c of [
      { field: 'body', operator: 'contains', value: 'x' },
      { field: 'has_attachment', operator: 'contains', value: '' },
      { field: 'read_status', operator: 'contains', value: 'read' },
      { field: 'subject', operator: 'regex', value: 'a+' },
    ]) {
      expect(fromInboxRule({ ...base, conditions: [base.conditions[0], c] }, folders)).toMatchObject({
        ok: false,
        reason: 'unsupported_condition',
      });
    }
    expect(fromInboxRule({ ...base, actions: [{ type: 'notify', value: '' }] }, folders)).toMatchObject({
      ok: false,
      reason: 'no_action',
    });
    expect(
      fromInboxRule({ ...base, actions: [{ type: 'delete', value: '' }] }, { trash: null, archive: null }),
    ).toMatchObject({ ok: false, reason: 'no_action' });
    expect(
      fromInboxRule({ ...base, actions: [{ type: 'forward', value: 'not an address' }] }, folders),
    ).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  it('survives the script round trip', () => {
    const out = fromInboxRule(
      {
        name: 'n "q" \\',
        conditions: [{ field: 'to', operator: 'starts_with', value: 'me*?' }],
        actions: [{ type: 'move', value: 'A "b" \\c' }],
      },
      folders,
    );
    if (!out.ok) throw new Error(out.detail);
    const filters = { rules: [out.rule], vacation: null };
    expect(readScript(generateScript(filters, { extensions: ['fileinto'] }))).toEqual({
      status: 'managed',
      filters,
    });
  });
});

describe('Server filters screen rules', () => {
  const screen = [
    { field: 'from', contains: 'boss@example.org', action: 'move', folder: 'Work/Boss' },
    { field: 'subject', contains: '[list]', action: 'markRead' },
    { field: 'recipient', contains: 'spam', action: 'delete' },
    { field: 'from', contains: 'x@example.org', action: 'redirect', address: 'y@example.org' },
  ] as const;

  it('go to the script and come back the same', () => {
    const checked = validateFilterRules(screen);
    if (!checked.ok) throw new Error(checked.error);
    const rules = fromFilterRules(checked.value, { trashFolder: 'Trash' });
    const script = generateScript({ rules, vacation: null }, { extensions: ['fileinto', 'imap4flags'] });
    const read = readScript(script);
    expect(read.status).toBe('managed');
    expect(toFilterRules(read.filters?.rules ?? [], { trashFolder: 'Trash' })).toEqual(screen);
  });

  it('are refused when they need a Trash folder there is none of', () => {
    expect(() => fromFilterRules([screen[2]], { trashFolder: null })).toThrow(
      expect.objectContaining({ code: 'no_trash' }),
    );
  });

  it('give null when a rule does not fit the screen', () => {
    const [moved] = fromFilterRules([screen[0]], { trashFolder: 'Trash' });
    if (!moved) throw new Error('no rule');
    expect(toFilterRules([{ ...moved, name: 'x' }], { trashFolder: 'Trash' })).toBeNull();
    expect(toFilterRules([{ ...moved, stop: false }], { trashFolder: 'Trash' })).toBeNull();
    expect(toFilterRules([{ ...moved, enabled: false }], { trashFolder: 'Trash' })).toBeNull();
    expect(
      toFilterRules([{ ...moved, actions: [{ type: 'discard' }] }], { trashFolder: 'Trash' }),
    ).toBeNull();
  });

  it('are validated as before', () => {
    expect(validateFilterRules([{ field: 'subject', contains: 'a\r\nb', action: 'markRead' }])).toMatchObject(
      {
        ok: false,
        index: 0,
      },
    );
    expect(validateFilterRules([{ field: 'body', contains: 'a', action: 'markRead' }]).ok).toBe(false);
    expect(
      validateFilterRules([{ field: 'from', contains: 'a', action: 'redirect', address: 'a@b.c"' }]).ok,
    ).toBe(false);
  });
});
