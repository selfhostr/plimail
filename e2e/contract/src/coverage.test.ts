import * as contract from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  computeCoverage,
  type Exemption,
  formatReport,
  wants,
  wsEventsSentInV1,
  wsGaps,
} from './coverage.ts';
import { exemptions, wsExemptions } from './coverage-allowlist.ts';
import { fixtureFiles } from './fixtures/index.ts';
import { mergeFixtures } from './plan.ts';
import { collectRoutes, type DomainRoutes } from './routes.ts';

describe('contract coverage by the fixtures', () => {
  it('has no gap and no stale exemption (add a fixture, or an entry with its reason, to coverage-allowlist.ts)', () => {
    const report = computeCoverage(
      collectRoutes(contract as Record<string, unknown>),
      mergeFixtures(fixtureFiles),
      exemptions,
    );
    expect(report.gaps.length + report.staleExemptions.length, formatReport(report)).toBe(0);
  });

  it('gives every exemption a reason', () => {
    expect(exemptions.filter((e) => !e.reason.trim())).toEqual([]);
  });
});

describe('V1 WebSocket events', () => {
  it('leave out the events V1 never sends', () => {
    const sent = wsEventsSentInV1();
    expect(sent).toContain('new_messages');
    expect(sent).not.toContain('mail_import_progress');
    expect(sent).not.toContain('secure_message_reply');
  });

  it('exempt only events V1 sends', () => {
    expect(wsGaps({}, wsExemptions).stale).toEqual([]);
  });

  it('report an event the run did not see, unless exempted', () => {
    const seen = Object.fromEntries(wsEventsSentInV1().map((t) => [t, 1]));
    expect(wsGaps(seen, []).missing).toEqual([]);
    delete seen.sync_complete;
    expect(wsGaps(seen, []).missing).toEqual(['sync_complete']);
    expect(wsGaps(seen, [{ event: 'sync_complete', reason: 'lab' }]).missing).toEqual([]);
    expect(wsGaps(seen, [{ event: 'nope', reason: 'x' }]).stale).toHaveLength(1);
  });
});

const route = (id: string, responses: Record<number, z.ZodType>, extra: object = {}) =>
  ({ id, method: 'POST', path: '/api/x', auth: 'session', responses, spec: 's', ...extra }) as never;
const domains = (...routes: never[]): DomainRoutes[] => [{ domain: 'x', exportName: 'xRoutes', routes }];

describe('computeCoverage', () => {
  const r = route('x.go', { 200: z.unknown(), 400: z.unknown(), 401: z.unknown(), 404: z.unknown() });

  it('wants a success and each documented error, 401 left to the probe of a session route', () => {
    expect(wants(r)).toEqual(['success', 400, 404]);
    expect(wants(route('x.open', { 200: z.unknown(), 401: z.unknown() }, { auth: 'none' }))).toEqual([
      'success',
      401,
    ]);
  });

  it('counts a case by its expected status, and ignores a skipped one', () => {
    const fixtures = new Map([['x.go', [{}, { expectStatus: 400 }, { expectStatus: 404, skip: 'no' }]]]);
    const report = computeCoverage(domains(r), fixtures, []);
    expect(report.gaps).toEqual([{ route: 'x.go', want: 404 }]);
    expect(report.covered).toBe(2);
  });

  it('exempts by id, group or everything, and flags an exemption that exempts nothing', () => {
    const fixtures = new Map([['x.go', [{}]]]);
    const ex = (route: string, want: Exemption['want']): Exemption => ({ route, want, reason: 'why' });
    const ok = computeCoverage(domains(r), fixtures, [ex('x.go', 400), ex('x.*', 404)]);
    expect(ok.gaps).toEqual([]);
    expect(ok.staleExemptions).toEqual([]);
    const stale = computeCoverage(domains(r), fixtures, [
      ex('x.go', 400),
      ex('x.go', 404),
      ex('x.go', 'success'),
      ex('x.gone', 400),
      ex('y.*', 404),
      ex('x.go', 500),
    ]);
    expect(stale.staleExemptions).toEqual([
      'x.go success: exempt but covered',
      'x.gone 400: no such route',
      'y.* 404: matches no gap',
      'x.go 500: status not documented',
    ]);
  });

  it('runs a bare GET once without a fixture', () => {
    const get = route('x.list', { 200: z.unknown() }, { method: 'GET' });
    expect(computeCoverage(domains(get), new Map(), []).gaps).toEqual([]);
    expect(computeCoverage(domains(r), new Map(), []).gaps).toHaveLength(3);
  });
});
