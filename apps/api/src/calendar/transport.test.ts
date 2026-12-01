import { CaldavReadOnlyError } from '@plimail/calendar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caldavTransport, pinnedFetch } from './transport.ts';

afterEach(() => vi.unstubAllEnvs());

// A port nothing listens on: a request that got past the check would fail with a connection error.
const URL_ = 'http://127.0.0.1:9/cal/e.ics';
const policy = { allowPrivate: true, plaintextPrivateOnly: false };

describe('pinnedFetch with CALDAV_READ_ONLY', () => {
  it('refuses a write verb before any lookup or connection', async () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    for (const method of ['PUT', 'DELETE', 'MOVE', 'MKCALENDAR', 'PROPPATCH', 'POST']) {
      await expect(pinnedFetch(URL_, { method, body: 'x' }, policy)).rejects.toBeInstanceOf(
        CaldavReadOnlyError,
      );
      await expect(
        caldavTransport(async () => ['192.0.2.1']).fetch(URL_, { method }, policy),
      ).rejects.toBeInstanceOf(CaldavReadOnlyError);
    }
  });

  it('lets a read through to the network', async () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const err = await pinnedFetch(URL_, { method: 'PROPFIND' }, policy).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(CaldavReadOnlyError);
  });
});
