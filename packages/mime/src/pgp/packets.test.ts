import { describe, expect, it } from 'vitest';
import { ALICE, ALICE_FPR, CAROL } from './keys.testkit.ts';
import { armor, crc24, dearmor, emailFromUserId, parseKeyPacket, readPackets, TAG } from './packets.ts';

const alice = Buffer.from(ALICE, 'base64');

describe('OpenPGP packets', () => {
  it('computes the armor checksum of RFC 9580', () => {
    expect(crc24(new Uint8Array())).toBe(0xb704ce);
    expect(crc24(Buffer.from('123456789'))).toBe(0x21cf02);
  });

  it('armors and dearmors a key, and refuses a damaged one', () => {
    const text = armor('PGP PUBLIC KEY BLOCK', alice);
    expect(dearmor(text)).toEqual({ type: 'PGP PUBLIC KEY BLOCK', bytes: alice });
    const withHeaders = text.replace('-----\n\n', '-----\nComment: test\nVersion: x\n\n');
    expect(dearmor(withHeaders).bytes).toEqual(alice);
    const lines = text.split('\n');
    lines[2] = `${lines[2]?.[0] === 'A' ? 'B' : 'A'}${lines[2]?.slice(1)}`;
    expect(() => dearmor(lines.join('\n'))).toThrow(/checksum/);
    expect(() => dearmor(text.replace(/-----END[^\n]*\n/, ''))).toThrow(/END/);
    expect(() => dearmor(text.replace('\n=', '\n<b>x</b>\n='))).toThrow(/base64/);
    expect(() => dearmor('-----BEGIN PGP FOO-----\n\nAAAA\n-----END PGP FOO-----')).toThrow();
  });

  it('frames packets and takes the v4 fingerprint GnuPG shows', () => {
    const packets = readPackets(alice);
    expect(packets.map((p) => p.tag)).toEqual([
      TAG.PUBLIC_KEY,
      TAG.USER_ID,
      TAG.SIGNATURE,
      TAG.PUBLIC_SUBKEY,
      TAG.SIGNATURE,
    ]);
    const key = parseKeyPacket(packets[0] as (typeof packets)[number]);
    expect(key.fingerprint).toBe(ALICE_FPR);
    expect(key.keyId).toBe(ALICE_FPR.slice(-16).toLowerCase());
    expect(key.algorithm).toBe(22); // EdDSA (legacy)
    expect(packets.at(-1)?.end).toBe(alice.length);
  });

  it('refuses truncated or foreign data', () => {
    expect(() => readPackets(alice.subarray(0, alice.length - 3))).toThrow(/truncated/);
    expect(() => readPackets(Buffer.from('hello'))).toThrow(/not OpenPGP/);
    expect(readPackets(Buffer.from(CAROL, 'base64')).length).toBeGreaterThan(6);
  });

  it('reads the address of a user ID', () => {
    expect(emailFromUserId('Alice Test <Alice@Example.test>')).toBe('alice@example.test');
    expect(emailFromUserId('bob@example.test')).toBe('bob@example.test');
    expect(emailFromUserId('No Address')).toBeNull();
  });
});
