import type { FlagsEvent, ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { collectFlagsPush, FLAGS_PUSH_MAX } from './flagsPush.ts';

const client = (mailbox: unknown) => ({ mailbox }) as unknown as ImapFlow;
const ev = (over: Partial<FlagsEvent> = {}): FlagsEvent => ({
  path: 'INBOX',
  seq: 1,
  flags: new Set(['\\Seen']),
  ...over,
});

describe('collectFlagsPush', () => {
  it('keeps the UIDVALIDITY of the mailbox that heard the push', () => {
    const c = client({ path: 'INBOX', uidValidity: 77n });
    const push = collectFlagsPush(null, c, ev({ uid: 5 }));
    expect(push).toEqual({
      path: 'INBOX',
      uidValidity: 77,
      changes: [{ seq: 1, uid: 5, flags: ['\\Seen'] }],
      overflow: false,
    });
  });

  it('marks the push cut short past the cap, for another mailbox or an unreadable event', () => {
    const c = client({ path: 'INBOX', uidValidity: 77n });
    let push = collectFlagsPush(null, c, ev());
    for (let i = 1; i < FLAGS_PUSH_MAX; i++) push = collectFlagsPush(push, c, ev({ seq: i + 1 }));
    expect(push.overflow).toBe(false);
    push = collectFlagsPush(push, c, ev({ seq: 9999 }));
    expect(push).toMatchObject({ overflow: true });
    expect(push.changes).toHaveLength(FLAGS_PUSH_MAX);
    expect(collectFlagsPush(null, c, ev()).overflow).toBe(false);
    expect(collectFlagsPush(collectFlagsPush(null, c, ev()), c, ev({ path: 'Archive' })).overflow).toBe(true);
    expect(collectFlagsPush(null, client(false), {} as FlagsEvent)).toMatchObject({
      uidValidity: null,
      overflow: true,
    });
  });
});
