import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { CaldavReadOnlyError } from '@plimail/calendar';
import { ResponseTooLargeError } from '@plimail/carddav';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertCarddavMethodAllowed, CarddavReadOnlyError, carddavReadOnly } from './readOnly.ts';
import { carddavFetch, carddavTransport } from './transport.ts';

afterEach(() => vi.unstubAllEnvs());

// A port nothing listens on: a request that got past the check would fail with a connection error.
const URL_ = 'http://127.0.0.1:9/dav/ann/book/card.vcf';
const policy = { allowPrivate: true, plaintextPrivateOnly: false };

describe('CARDDAV_READ_ONLY', () => {
  it('fails closed: any value but empty, 0 or false', () => {
    for (const v of ['1', 'true', 'yes', 'on', 'x', ' TRUE '])
      expect(carddavReadOnly({ CARDDAV_READ_ONLY: v })).toBe(true);
    for (const v of ['', ' ', '0', 'false', 'FALSE'])
      expect(carddavReadOnly({ CARDDAV_READ_ONLY: v })).toBe(false);
    expect(carddavReadOnly({})).toBe(false);
  });

  it('refuses a write verb only', () => {
    const env = { CARDDAV_READ_ONLY: '1' };
    for (const m of ['PUT', 'DELETE', 'MKCOL', 'PROPPATCH', 'POST', 'MOVE']) {
      expect(() => assertCarddavMethodAllowed(m, env)).toThrow(CarddavReadOnlyError);
    }
    for (const m of ['GET', 'PROPFIND', 'REPORT', 'OPTIONS', 'HEAD'])
      expect(() => assertCarddavMethodAllowed(m, env)).not.toThrow();
  });

  it('the transport refuses a write verb before any lookup or connection', async () => {
    vi.stubEnv('CARDDAV_READ_ONLY', '1');
    for (const method of ['PUT', 'DELETE']) {
      await expect(carddavFetch(URL_, { method, body: 'x' }, policy)).rejects.toBeInstanceOf(
        CarddavReadOnlyError,
      );
      await expect(
        carddavTransport(async () => ['192.0.2.1']).fetch(URL_, { method }, policy),
      ).rejects.toBeInstanceOf(CarddavReadOnlyError);
    }
  });

  it('is its own switch: CALDAV_READ_ONLY does not stop CardDAV, and the reverse', async () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const err = await carddavFetch(URL_, { method: 'PUT', body: 'x' }, policy).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(CaldavReadOnlyError);
    expect(err).not.toBeInstanceOf(CarddavReadOnlyError);
  });

  it('lets a read through to the network', async () => {
    vi.stubEnv('CARDDAV_READ_ONLY', '1');
    const err = await carddavFetch(URL_, { method: 'PROPFIND' }, policy).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(CarddavReadOnlyError);
  });
});

describe('carddavFetch', () => {
  it('reports a too large answer with the CardDAV error class', async () => {
    const server = http.createServer((_req, res) => res.end('x'.repeat(2048)));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const err = await carddavFetch(
        `http://127.0.0.1:${port}/`,
        { method: 'GET' },
        { ...policy, maxBytes: 100 },
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ResponseTooLargeError);
    } finally {
      server.close();
    }
  });

  it('refuses a private address unless the admin allowed it', async () => {
    const err = await carddavFetch(
      URL_,
      { method: 'PROPFIND' },
      { allowPrivate: false, plaintextPrivateOnly: true },
    ).catch((e: unknown) => e);
    expect(String(err)).toMatch(/private or reserved/);
  });
});

// Architecture: every CardDAV client of apps/api is built on the guarded transport, in clients.ts only.
describe('one point of control for CardDAV writes', () => {
  it('no other file of apps/api builds a CarddavClient', () => {
    const root = join(import.meta.dirname, '..');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (
          /\.ts$/.test(e.name) &&
          !/\.test\.ts$/.test(e.name) &&
          /new CarddavClient\(/.test(readFileSync(full, 'utf8'))
        ) {
          found.push(full.slice(root.length + 1));
        }
      }
    };
    walk(root);
    expect(found).toEqual(['addressBooks/clients.ts']);
    expect(readFileSync(join(root, 'addressBooks/clients.ts'), 'utf8')).toContain(
      'new CarddavClient(carddavTransport(',
    );
  });
});
