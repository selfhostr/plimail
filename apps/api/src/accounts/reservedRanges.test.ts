// One table of reserved ranges, checked through every path that applies the host policy: the literal check
// (account hosts), the resolved-address check (accounts, CalDAV, SMTP), and the outbound guard that serves the
// image proxy and the unsubscribe call, and the public-host check of the system SMTP and push endpoints.
// The ranges are core's `isBlockedAddress`.
import { isBlockedAddress } from '@plimail/core';
import { describe, expect, it } from 'vitest';
import { isPublicHost } from '../auth/hosts.ts';
import { checkAddresses } from '../calendar/transport.ts';
import { checkedAddress, OutboundError } from '../mail/outbound.ts';
import { isNeverReachable } from '../privateTargets.ts';
import { validateHost, validateHostLiteral } from './hosts.ts';

const REFUSED = [
  // IPv4 special-purpose registry
  '0.0.0.0',
  '0.1.2.3',
  '10.0.0.1',
  '100.64.0.1',
  '100.127.255.254',
  '127.0.0.1',
  '169.254.1.1',
  '172.16.0.1',
  '192.0.0.1',
  '192.0.2.5',
  '192.88.99.1',
  '192.168.1.1',
  '198.18.0.1',
  '198.19.255.255',
  '198.51.100.7',
  '203.0.113.9',
  '224.0.0.1',
  '239.255.255.250',
  '240.0.0.1',
  '255.255.255.255',
  // IPv6 special-purpose registry
  '::',
  '::1',
  '::7f00:1',
  '100::1',
  '2001::1',
  '2001:2::1',
  '2001:db8::1',
  '2002:7f00:1::',
  '2002:a00:1::1',
  '3fff::1',
  '3fff:fff::1',
  '5f00::1',
  'fc00::1',
  'fd12:3456::1',
  'fe80::1',
  'fec0::1',
  'feff::1',
  'ff00::1',
  'ff02::1',
  'ff0e::1',
  // IPv4 carried inside IPv6
  '::ffff:10.0.0.1',
  '::ffff:7f00:1',
  '::ffff:0:7f00:1',
  '64:ff9b::7f00:1',
  '64:ff9b::a9fe:a9fe',
  // 64:ff9b:1::/48 (RFC 8215): IPv4 in bits 48-63 and 72-87, here 127.0.0.1 and 169.254.169.254
  '64:ff9b:1:7f00:0:1:0:0',
  '64:ff9b:1:a9fe:0:a9:fe00:0',
  // NAT64 is refused whatever it carries, a public IPv4 address too: the translator is a gateway on the
  // instance's own network (93.184.216.34 in both prefixes, then other forms of the local-use one).
  '64:ff9b::5db8:d822',
  '64:ff9b:1:5db8:0:d8:2200:0',
  '64:ff9b:1::1:2:3:4',
  '64:ff9b:1:808:100:808:800:0',
];

const ALLOWED = [
  '1.1.1.1',
  '93.184.216.34',
  '100.128.0.1',
  '172.32.0.1',
  '192.0.3.1',
  '198.20.0.1',
  '223.255.255.255',
  '2606:2800:220:1::1',
  '2a00:1450:4001::1',
  '2002:5db8:d822::1',
  '2001:4860:4860::8888',
  '::ffff:93.184.216.34',
  '3ffe::1',
];

const resolver = (address: string) => async () => [
  { address, family: address.includes(':') ? (6 as const) : (4 as const) },
];

describe('reserved ranges', () => {
  it.each(REFUSED)('isBlockedAddress refuses %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(ALLOWED)('isBlockedAddress accepts %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });

  it.each(REFUSED)('system SMTP and push host check refuses %s, literal or resolved', async (ip) => {
    expect(await isPublicHost(ip.includes(':') ? `[${ip}]` : ip)).toBe(false);
    expect(await isPublicHost('smtp.example', async () => [ip])).toBe(false);
  });

  it.each(ALLOWED)('system SMTP and push host check accepts %s', async (ip) => {
    expect(await isPublicHost('smtp.example', async () => [ip])).toBe(true);
  });

  it.each(REFUSED)('account host literal refuses %s', (ip) => {
    expect(validateHostLiteral(ip.includes(':') ? `[${ip}]` : ip)).not.toBeNull();
  });

  it.each(ALLOWED)('account host literal accepts %s', (ip) => {
    expect(validateHostLiteral(ip.includes(':') ? `[${ip}]` : ip)).toBeNull();
  });

  it.each(REFUSED)('account host resolving to %s is refused', async (ip) => {
    expect(await validateHost('mail.example', async () => [ip])).toBe(
      'Host resolves to a private or reserved IP address',
    );
  });

  it.each(REFUSED)('CalDAV address check refuses %s', (ip) => {
    expect(checkAddresses([ip], { allowPrivate: false, plaintextPrivateOnly: false }, false)).not.toBeNull();
    // Allowing private hosts never opens loopback, link-local, metadata and the like (privateTargets.ts).
    const allowed = checkAddresses([ip], { allowPrivate: true, plaintextPrivateOnly: false }, false);
    if (isNeverReachable(ip)) expect(allowed).not.toBeNull();
    else expect(allowed).toBeNull();
  });

  it.each(ALLOWED)('CalDAV address check accepts %s', (ip) => {
    expect(checkAddresses([ip], { allowPrivate: false, plaintextPrivateOnly: false }, false)).toBeNull();
  });

  it.each(REFUSED)('outbound guard (image proxy, unsubscribe) refuses the literal %s', async (ip) => {
    const host = ip.includes(':') ? `[${ip}]` : ip;
    await expect(checkedAddress(new URL(`https://${host}/x`), resolver(ip))).rejects.toBeInstanceOf(
      OutboundError,
    );
  });

  it.each(REFUSED)('outbound guard refuses a name resolving to %s', async (ip) => {
    await expect(checkedAddress(new URL('https://cdn.example/x'), resolver(ip))).rejects.toMatchObject({
      reason: 'blocked',
    });
  });

  it.each(ALLOWED)('outbound guard accepts a name resolving to %s', async (ip) => {
    await expect(checkedAddress(new URL('https://cdn.example/x'), resolver(ip))).resolves.toMatchObject({
      address: ip,
    });
  });
});
