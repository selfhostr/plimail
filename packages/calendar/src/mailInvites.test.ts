import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeInvite,
  FAILED_FETCHES_MAX,
  type InvitePartReader,
  MailInvites,
  RETRY_AFTER_MS,
} from './mailInvites.ts';
import { fixture } from './testing/fixtures.ts';
import { recordingDb } from './testing/recordingDb.ts';

const REQUEST = fixture('outlook-romance.ics');
const PARTS = [
  { part: '2', type: 'text/calendar', encoding: 'base64', charset: 'windows-1252', method: 'REQUEST' },
];

describe('describeInvite', () => {
  it('reads the columns the pending list filters on', () => {
    expect(describeInvite(REQUEST)).toEqual({
      method: 'REQUEST',
      uid: '040000008200E00074C5B7101A82E00800000000A0B1C2D3E4F5A60100000000000000001000000012345678',
      sequence: 0,
      rangeEnd: new Date('2026-12-04T10:30:00.000Z'),
    });
    // METHOD from the part's Content-Type when the object has none.
    expect(describeInvite(REQUEST.replace('METHOD:REQUEST\r\n', ''), 'CANCEL')?.method).toBe('CANCEL');
    expect(describeInvite('hello')).toBeNull();
    expect(describeInvite('BEGIN:VCALENDAR\r\nEND:VCALENDAR')).toBeNull();
  });
});

describe('MailInvites', () => {
  const pendingRow = {
    message_id: 'msg-1',
    parts: PARTS,
    uid: '4021',
    folder: 'INBOX',
    account_id: 'acc-1',
    rfc_message_id: '<x@example.com>',
  };

  it('records where an invitation is, without resetting one already read', async () => {
    const { db, queries } = recordingDb();
    await new MailInvites({ db }).recordInviteParts('acc-1', 'INBOX', 4021, PARTS as never);
    expect(queries[0]?.sql).toBe(
      'insert into "mail_invites" ("message_id", "account_id", "parts") select "id", "account_id", $1::jsonb as "parts" from "messages" where "account_id" = $2 and "folder" = $3 and "uid" = $4 on conflict ("message_id") do nothing',
    );
    expect(queries[0]?.parameters).toEqual([JSON.stringify(PARTS), 'acc-1', 'INBOX', '4021']);
  });

  it('reads pending objects through the engine, decodes the charset, and stores them once', async () => {
    const { db, queries } = recordingDb((q) => (q.sql.startsWith('select') ? [pendingRow] : []));
    const calls: unknown[] = [];
    const reader: InvitePartReader = {
      async fetchParts(ref, parts) {
        calls.push([ref, parts]);
        // windows-1252 é (0xE9) in the summary.
        const bytes = Buffer.from(REQUEST.replace('Revue trimestrielle', 'Revue détaillée'), 'latin1');
        return new Map([['2', new Uint8Array(bytes)]]);
      },
    };
    await new MailInvites({ db, reader }).readPendingObjects('user-1');
    expect(calls).toEqual([
      [
        { accountId: 'acc-1', folder: 'INBOX', uid: 4021, messageId: '<x@example.com>' },
        [{ part: '2', encoding: 'base64' }],
      ],
    ]);
    const update = queries.find((q) => q.sql.startsWith('update'));
    expect(update?.sql).toContain('where "message_id" = $6 and "ical" is null');
    expect(update?.parameters[0]).toContain('Revue détaillée');
    expect(update?.parameters.slice(1, 4)).toEqual(['REQUEST', expect.any(String), 0]);
    const select = queries[0];
    expect(select?.sql).toContain('make_interval(days => $');
    expect(select?.sql).toContain('order by "m"."date" desc limit $');
  });

  it('does not retry a failed fetch for ten minutes', async () => {
    const { db } = recordingDb((q) => (q.sql.startsWith('select') ? [pendingRow] : []));
    let fetches = 0;
    const reader: InvitePartReader = {
      async fetchParts() {
        fetches++;
        return new Map();
      },
    };
    const invites = new MailInvites({ db, reader });
    const now = Date.now();
    await invites.readPendingObjects('u', { now });
    await invites.readPendingObjects('u', { now: now + 1000 });
    expect(fetches).toBe(1);
    await invites.readPendingObjects('u', { now: now + RETRY_AFTER_MS + 1000 });
    expect(fetches).toBe(2);
  });

  describe('failed fetches held', () => {
    afterEach(() => vi.useRealTimers());
    const failing: InvitePartReader = { fetchParts: async () => new Map() };
    const pending = () => {
      let ids: string[] = [];
      const { db } = recordingDb((q) =>
        q.sql.startsWith('select') ? ids.map((id) => ({ ...pendingRow, message_id: id })) : [],
      );
      return { db, serve: (next: string[]) => (ids = next) };
    };

    it('drops failures past the retry delay as new ones arrive', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { db, serve } = pending();
      const invites = new MailInvites({ db, reader: failing });
      serve(Array.from({ length: 20 }, (_, i) => `old-${i}`));
      await invites.readPendingObjects('u', { max: 20 });
      expect(invites.failuresHeld).toBe(20);
      vi.setSystemTime(Date.now() + RETRY_AFTER_MS);
      serve(['fresh']);
      await invites.readPendingObjects('u');
      expect(invites.failuresHeld).toBe(1);
    });

    it(`keeps at most ${FAILED_FETCHES_MAX}, the oldest first out`, async () => {
      const { db, serve } = pending();
      const invites = new MailInvites({ db, reader: failing });
      const ids = Array.from({ length: FAILED_FETCHES_MAX + 1 }, (_, i) => `m-${i}`);
      serve(ids);
      await invites.readPendingObjects('u', { max: ids.length, timeoutMs: 60_000 });
      expect(invites.failuresHeld).toBe(FAILED_FETCHES_MAX);
    });
  });

  it('marks a message whose parts hold no invitation as read and empty', async () => {
    const { db, queries } = recordingDb((q) => (q.sql.startsWith('select') ? [pendingRow] : []));
    const reader: InvitePartReader = {
      fetchParts: async () => new Map([['2', new TextEncoder().encode('not ical')]]),
    };
    await new MailInvites({ db, reader }).readPendingObjects('u');
    expect(queries.find((q) => q.sql.startsWith('update'))?.parameters.slice(0, 5)).toEqual([
      '',
      null,
      null,
      null,
      null,
    ]);
  });

  it('lists the read invitations that may still matter', async () => {
    const { db, queries } = recordingDb(() => [{ message_id: 'm', ical: REQUEST }]);
    expect(await new MailInvites({ db }).invitationMail('user-1')).toHaveLength(1);
    expect(queries[0]?.sql).toContain(
      'left join "folders" as "f" on "f"."account_id" = "m"."account_id" and "f"."path" = "m"."folder"',
    );
    expect(queries[0]?.sql).toContain('("i"."range_end" is null or "i"."range_end" > now())');
  });
});
