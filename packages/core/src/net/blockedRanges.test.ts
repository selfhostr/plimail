import { describe, expect, it } from 'vitest';
import { ipv4CarriedBy, isBlockedAddress } from './blockedRanges.ts';

const BLOCKED = [
  // IPv4 special-purpose registry
  '0.0.0.0',
  '0.1.2.3',
  '10.0.0.1',
  '100.64.0.1',
  '100.127.255.254',
  '127.0.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '172.31.255.255',
  '192.0.0.8',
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
  '::8.8.8.8',
  '100::1',
  '2001::1',
  '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  '2001:2::1',
  '2001:db8::1',
  '3fff::1',
  '3fff:fff::1',
  '5f00::1',
  'fc00::1',
  'fd12:3456::1',
  'fe80::1',
  'fe80::1%eth0',
  'fec0::1',
  'feff::1',
  'ff00::1',
  'ff02::1',
  'ff0e::1',
  // IPv4 carried inside IPv6
  '::ffff:10.0.0.1',
  '::FFFF:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:0:7f00:1',
  '::ffff:0:a9fe:a9fe',
  '2002:7f00:1::',
  '2002:a00:1::1',
  '2002:a9fe:a9fe::1',
  // NAT64 refused whatever it carries: the translator sits on the instance's network
  '64:ff9b::7f00:1',
  '64:ff9b::a9fe:a9fe',
  '64:ff9b::5db8:d822',
  '64:ff9b::93.184.216.34',
  '64:ff9b:1:7f00:0:1:0:0',
  '64:ff9b:1:5db8:0:d8:2200:0',
  '64:ff9b:1::1:2:3:4',
  // not an address at all
  '',
  'localhost',
  'mail.example.org',
  '127.1',
  '2130706433',
  '0x7f000001',
  '[::1]',
  '1.2.3.4.5',
];

const PUBLIC = [
  '1.1.1.1',
  '8.8.8.8',
  '93.184.216.34',
  '100.128.0.1',
  '172.32.0.1',
  '192.0.3.1',
  '192.88.100.1',
  '198.20.0.1',
  '223.255.255.255',
  ' 93.184.216.34 ',
  '2606:2800:220:1::1',
  '2a00:1450:4001::1',
  '2001:4860:4860::8888',
  '2002:5db8:d822::1',
  '::ffff:93.184.216.34',
  '::ffff:5db8:d822',
  '3ffe::1',
];

describe('isBlockedAddress', () => {
  it.each(BLOCKED)('blocks %j', (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(PUBLIC)('lets %j through', (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe('ipv4CarriedBy', () => {
  it.each([
    ['::ffff:127.0.0.1', '127.0.0.1'],
    ['::ffff:a9fe:a9fe', '169.254.169.254'],
    ['::FFFF:0:7f00:1', '127.0.0.1'],
    ['2002:a9fe:a9fe::1', '169.254.169.254'],
    ['64:ff9b::a9fe:a9fe', '169.254.169.254'],
    ['64:ff9b::8.8.8.8', '8.8.8.8'],
    ['fe80::ffff:7f00:1%eth0', null],
    ['::1', null],
    ['2606:2800:220:1::1', null],
    ['127.0.0.1', null],
    ['not an address', null],
  ])('%s carries %s', (ip, v4) => expect(ipv4CarriedBy(ip)).toBe(v4));
});
