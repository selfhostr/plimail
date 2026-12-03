import { describe, expect, it } from 'vitest';
import { carddavTransport } from './addressBooks/transport.ts';
import { caldavTransport } from './calendar/transport.ts';
import {
  DAV_PRIVATE_PORTS,
  davTargetRefusal,
  davTargetRule,
  isNeverReachable,
  labLoopbackMailHosts,
  MAIL_NEVER_REACHABLE,
  mailHostRefusal,
  mailTargetRefusal,
  NEVER_REACHABLE,
  neverReachableHost,
  PRIVATE_PORT_REFUSED,
  parsePortList,
} from './privateTargets.ts';

const NEVER = [
  '0.0.0.0',
  '127.0.0.1',
  '127.10.0.1',
  '169.254.169.254',
  '169.254.1.1',
  '224.0.0.1',
  '255.255.255.255',
  '100.100.100.200',
  '192.0.0.192',
  '::',
  '::1',
  'fe80::1',
  'fe80::1%eth0',
  'ff02::1',
  'fd00:ec2::254',
  '::ffff:127.0.0.1',
  '::ffff:169.254.169.254',
  '::ffff:a9fe:a9fe',
  '::ffff:0:7f00:1',
  '2002:a9fe:a9fe::',
  '64:ff9b::a9fe:a9fe',
  '64:ff9b:1::1',
  '2001::1',
  '168.63.129.16',
  'not an address',
];

const PRIVATE_OK = [
  '10.0.0.5',
  '172.17.0.5',
  '192.168.1.10',
  '100.64.0.1',
  'fd00::5',
  'fd00:ec2::253',
  '::ffff:10.0.0.5',
];

describe('isNeverReachable', () => {
  it.each(NEVER)('refuses %s', (ip) => expect(isNeverReachable(ip)).toBe(true));
  it.each([...PRIVATE_OK, '93.184.216.34', '2606:2800:220:1::1'])('lets %s through', (ip) =>
    expect(isNeverReachable(ip)).toBe(false),
  );
});

describe('davTargetRefusal', () => {
  const rule = davTargetRule({ PORT: '3000' });

  it.each(NEVER.filter((ip) => ip !== 'not an address'))('refuses %s on any port', (ip) => {
    for (const port of [80, 443, 5232]) expect(davTargetRefusal([ip], port, rule)).toBe(NEVER_REACHABLE);
  });

  it('refuses a name when any of its addresses is never reachable', () => {
    expect(davTargetRefusal(['192.168.1.10', '127.0.0.1'], 443, rule)).toBe(NEVER_REACHABLE);
  });

  it.each(PRIVATE_OK)('limits %s to the DAV ports', (ip) => {
    for (const port of DAV_PRIVATE_PORTS) expect(davTargetRefusal([ip], port, rule)).toBeNull();
    for (const port of [22, 25, 3000, 5432, 6379, 8080, 9200]) {
      expect(davTargetRefusal([ip], port, rule)).toBe(PRIVATE_PORT_REFUSED);
    }
  });

  it('leaves a public address on any port', () => {
    expect(davTargetRefusal(['93.184.216.34'], 6379, rule)).toBeNull();
    expect(davTargetRefusal(['2606:2800:220:1::1'], 3000, rule)).toBeNull();
  });

  it('adds the listed ports, never the server own port', () => {
    const listed = davTargetRule({ PORT: '8443', PLIMAIL_DAV_PRIVATE_PORTS: '8080, 15232,x,70000' });
    expect(davTargetRefusal(['10.0.0.5'], 8080, listed)).toBeNull();
    expect(davTargetRefusal(['10.0.0.5'], 15232, listed)).toBeNull();
    expect(davTargetRefusal(['10.0.0.5'], 8443, listed)).toBe(PRIVATE_PORT_REFUSED);
    const own = davTargetRule({ PORT: '5232', PLIMAIL_DAV_PRIVATE_PORTS: '5232' });
    expect(davTargetRefusal(['10.0.0.5'], 5232, own)).toBe(PRIVATE_PORT_REFUSED);
  });

  it('defaults the server port to 3000', () => {
    expect(davTargetRefusal(['10.0.0.5'], 3000, davTargetRule({ PLIMAIL_DAV_PRIVATE_PORTS: '3000' }))).toBe(
      PRIVATE_PORT_REFUSED,
    );
  });

  it('parses the port list leniently', () => {
    expect(parsePortList(' 1, 65535 ,0,abc,,8.5')).toEqual([1, 65535]);
    expect(parsePortList(undefined)).toEqual([]);
  });
});

describe('neverReachableHost and the DAV transports', () => {
  const resolveTo = (ips: string[]) => async () => ips;

  it.each([
    'localhost',
    'dav.localhost',
    '127.0.0.1',
    '[::1]',
    '2130706433',
    '0x7f.1',
    '169.254.169.254',
    '[fd00:ec2::254]',
  ])('refuses the host %s', async (host) => {
    expect(await neverReachableHost(host, resolveTo([]))).toBe(NEVER_REACHABLE);
  });

  it('refuses a name that resolves to a never-reachable address', async () => {
    expect(await neverReachableHost('dav.lan', resolveTo(['10.0.0.5', '169.254.169.254']))).toBe(
      NEVER_REACHABLE,
    );
    expect(await neverReachableHost('dav.lan', resolveTo(['10.0.0.5']))).toBeNull();
    expect(
      await neverReachableHost('dav.lan', async () => {
        throw new Error('NXDOMAIN');
      }),
    ).toBeNull();
  });

  it('applies to the CalDAV and CardDAV host check when private hosts are allowed', async () => {
    for (const transport of [
      caldavTransport(resolveTo(['127.0.0.1'])),
      carddavTransport(resolveTo(['127.0.0.1'])),
    ]) {
      expect(await transport.validateHost('dav.lan', { allowPrivate: true })).toBe(NEVER_REACHABLE);
      expect(await transport.validateHost('169.254.169.254', { allowPrivate: true })).toBe(NEVER_REACHABLE);
      expect(await transport.validateHost('dav.lan', { allowPrivate: false })).not.toBeNull();
    }
    expect(
      await caldavTransport(resolveTo(['10.0.0.5'])).validateHost('dav.lan', { allowPrivate: true }),
    ).toBeNull();
  });
});

describe('mail servers (IMAP, SMTP, ManageSieve)', () => {
  const prod = { NODE_ENV: 'production', PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS: '1' };
  const lab = { NODE_ENV: 'test', PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS: '1' };

  it('refuses never-reachable addresses, private ones pass (the switch is applied elsewhere)', () => {
    for (const ip of [
      '127.0.0.1',
      '::1',
      '169.254.169.254',
      '168.63.129.16',
      '::ffff:168.63.129.16',
      'fd00:ec2::254',
    ]) {
      expect(mailTargetRefusal([ip], {})).toBe(MAIL_NEVER_REACHABLE);
    }
    expect(mailTargetRefusal(['10.0.0.5', '192.168.1.2'], {})).toBeNull();
    expect(mailTargetRefusal(['93.184.216.34'], {})).toBeNull();
  });

  it('lets loopback through only with the lab switch, never in production', () => {
    expect(labLoopbackMailHosts(lab)).toBe(true);
    expect(labLoopbackMailHosts(prod)).toBe(false);
    expect(labLoopbackMailHosts({})).toBe(false);
    expect(mailTargetRefusal(['127.0.0.1', '::1', '::ffff:127.0.0.1'], lab)).toBeNull();
    expect(mailTargetRefusal(['127.0.0.1'], prod)).toBe(MAIL_NEVER_REACHABLE);
    expect(mailTargetRefusal(['169.254.169.254'], lab)).toBe(MAIL_NEVER_REACHABLE);
  });

  it('checks a host name the same way', async () => {
    const to = (ips: string[]) => async () => ips;
    expect(await mailHostRefusal('localhost', to([]), {})).toBe(NEVER_REACHABLE);
    expect(await mailHostRefusal('localhost', to([]), lab)).toBeNull();
    expect(await mailHostRefusal('127.0.0.1', to([]), lab)).toBeNull();
    expect(await mailHostRefusal('[fd00:ec2::254]', to([]), lab)).toBe(MAIL_NEVER_REACHABLE);
    expect(await mailHostRefusal('imap.lan', to(['168.63.129.16']), lab)).toBe(MAIL_NEVER_REACHABLE);
    expect(await mailHostRefusal('imap.lan', to(['10.0.0.5']), {})).toBeNull();
  });
});
