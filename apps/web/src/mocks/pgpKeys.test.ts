import '../test/pgpRealm.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeRaw } from '../pgp/mime.ts';
import { verifyDetached } from '../pgp/openpgp.ts';
import { ANN_PUBLIC, RAW_SIGNED, RAW_TAMPERED } from './pgpKeys.ts';

const verdict = async (raw: string) => {
  const found = await analyzeRaw(new TextEncoder().encode(raw));
  if (found?.kind !== 'signed') throw new Error('not a signed message');
  return (await verifyDetached(found.signedBytes, found.signature, [ANN_PUBLIC])).state;
};

// The e2e specs freeze the browser clock (mail-safety on 30 Nov 2026): a key or a signature dated after it would
// read as invalid there, so the fixtures must verify at that date, and a changed body must still not.
describe('the PGP fixtures, with the clock where the e2e specs freeze it', () => {
  afterEach(() => vi.useRealTimers());

  it('verify as good on 30 Nov 2026', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T12:00:00+01:00') });
    expect(await verdict(RAW_SIGNED)).toBe('good');
  });

  it('a body changed after signing stays bad', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T12:00:00+01:00') });
    expect(await verdict(RAW_TAMPERED)).toBe('bad');
  });
});
