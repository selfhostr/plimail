import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  SieveConflict,
  SieveFilter,
  SieveReadOnly,
  SieveRejected,
  SieveSaved,
  SieveStatusResponse,
  SieveUpstreamFailure,
  sieveRoutes,
} from './sieve.ts';
import { v11EmptyRoutes } from './v1-1-empty.ts';

const specFile = readFileSync(new URL('../../../../specs/api/sieve.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

// What the old backend answered for an account with a Plimail script (routes/sieve.js l. 65-92).
const status = {
  supported: true,
  implementation: 'Dovecot Pigeonhole',
  extensions: ['fileinto', 'imap4flags', 'vacation', 'date', 'relational'],
  scripts: [
    { name: 'plimail', active: true },
    { name: 'roundcube', active: false },
  ],
  active: 'plimail',
  otherActive: null,
  plimail: {
    exists: true,
    managed: true,
    rules: [{ field: 'subject', contains: 'invoice', action: 'move', folder: 'Invoices' }],
    vacation: {
      enabled: true,
      subject: 'Away',
      body: 'Back on the 4th.',
      start: '2026-12-20',
      end: null,
      days: 7,
      addresses: [],
    },
    content: '# BEGIN PLIMAIL 0123\r\n...\r\n# END PLIMAIL\r\n',
  },
};

describe('sieve contract', () => {
  it('has unique ids, all prefixed sieve.', () => {
    const ids = sieveRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id.startsWith('sieve.')).toBe(true);
  });

  it('points every route at an existing anchor of specs/api/sieve.md', () => {
    for (const route of sieveRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/sieve.md');
      expect(anchors.has(anchor ?? ''), route.spec).toBe(true);
    }
  });

  it('is no longer in the V1.1-empty routes', () => {
    expect(v11EmptyRoutes.some((r) => r.id.startsWith('sieve.'))).toBe(false);
  });

  it('accepts the answers of the old backend', () => {
    expect(SieveStatusResponse.parse(status)).toBeTruthy();
    expect(SieveStatusResponse.parse({ supported: false, reason: 'no_starttls' })).toBeTruthy();
    expect(SieveStatusResponse.safeParse({ ...status, plimail: undefined }).success).toBe(false);
    expect(SieveSaved.parse({ ok: true, warnings: null, active: 'plimail' })).toBeTruthy();
    expect(
      SieveConflict.parse({
        error: '"roundcube" is the active script',
        code: 'other_active',
        active: 'roundcube',
      }),
    ).toBeTruthy();
    expect(
      SieveRejected.parse({ error: 'line 1: syntax error', code: 'sieve_rejected', serverCode: null }),
    ).toBeTruthy();
    expect(SieveUpstreamFailure.parse({ error: 'refused', code: 'sieve_auth_failed' })).toBeTruthy();
    expect(SieveReadOnly.safeParse({ error: 'off', code: 'caldav_read_only' }).success).toBe(false);
  });

  it('accepts the full filters of the new backend, and a stale save', () => {
    const filters = [
      {
        name: 'Big mail',
        logic: 'any',
        conditions: [
          { field: 'size', operator: 'over', value: '10M' },
          { field: 'header', headerName: 'x-spam', operator: 'equals', value: 'yes' },
        ],
        actions: [
          { type: 'fileinto', folder: 'Archive' },
          { type: 'addflag', flag: '\\Flagged' },
          { type: 'redirect', address: 'me@elsewhere.example', copy: true },
        ],
        stop: true,
        enabled: false,
      },
    ];
    const withFilters = {
      ...status,
      writable: false,
      plimail: { ...status.plimail, filters, revision: '0123456789abcdef' },
    };
    expect(SieveStatusResponse.parse(withFilters)).toBeTruthy();
    expect(
      SieveStatusResponse.parse({ ...withFilters, plimail: { ...status.plimail, filters: null } }),
    ).toBeTruthy();
    expect(SieveFilter.safeParse({ ...filters[0], enabled: true }).success).toBe(false);
    expect(SieveFilter.safeParse({ ...filters[0], actions: [{ type: 'keep' }] }).success).toBe(false);
    expect(SieveConflict.parse({ error: 'changed', code: 'stale' })).toBeTruthy();
  });

  it('documents 503 sieve_read_only on every route that writes, and on no read', () => {
    for (const route of sieveRoutes) {
      const writes = route.method !== 'GET' && route.id !== 'sieve.check';
      expect(503 in route.responses, route.id).toBe(writes);
    }
  });
});
