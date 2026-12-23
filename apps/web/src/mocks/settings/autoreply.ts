// Réglages > Courrier > Réponse automatique: the out-of-office reply of each account, kept in memory. Perso has one that runs on
// the server; the others have none yet.
import { route } from '@plimail/client';
import type { Autoreply } from '@plimail/contract';
import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

const PERSO = fx.accounts[0]?.id ?? '';

const empty = (accountId: string): Autoreply => ({
  accountId,
  enabled: false,
  startDate: null,
  endDate: null,
  timeZone: 'UTC',
  subjectMode: 'custom',
  subject: '',
  bodyText: '',
  bodyHtml: null,
  intervalDays: 7,
  mode: 'auto',
  engine: null,
  engineReason: null,
  updatedAt: null,
  sievePending: false,
});

function initial(): Map<string, Autoreply> {
  return new Map([
    [
      PERSO,
      {
        ...empty(PERSO),
        enabled: true,
        startDate: '2026-12-20',
        endDate: '2027-01-04',
        timeZone: 'Europe/Zurich',
        subject: 'Absent jusqu’au 4 janvier',
        bodyText: 'Bonjour, je suis absent jusqu’au 4 janvier.',
        intervalDays: 5,
        engine: 'sieve',
        updatedAt: '2026-12-01T09:00:00.000Z',
      },
    ],
  ]);
}

let state = initial();
/** The bodies of the saves, oldest first. */
export const autoreplySaves: { accountId: string; body: Record<string, unknown> }[] = [];

export function resetAutoreplyMocks() {
  state = initial();
  autoreplySaves.length = 0;
}

export function autoreplyState() {
  return state;
}

const known = (id: string) => fx.accounts.some((a) => a.id === id);

export const autoreplyHandlers = [
  mockRoute(route('autoreply.get'), ({ params }) => {
    const id = String(params.accountId);
    if (!known(id)) return fail(404, 'Not found');
    return state.get(id) ?? empty(id);
  }),
  mockRoute(route('autoreply.update'), async ({ params, request }) => {
    const id = String(params.accountId);
    if (!known(id)) return fail(404, 'Not found');
    const b = await body<Autoreply>(request);
    autoreplySaves.push({ accountId: id, body: b as never });
    const html = typeof b.bodyHtml === 'string' && b.bodyHtml !== '';
    const mode = b.mode ?? 'auto';
    const saved: Autoreply = {
      ...empty(id),
      ...b,
      bodyHtml: html ? (b.bodyHtml ?? null) : null,
      mode,
      engine: mode === 'plimail' || html ? 'plimail' : 'sieve',
      engineReason: mode === 'auto' && html ? 'html' : null,
      updatedAt: new Date().toISOString(),
    };
    state.set(id, saved);
    return saved;
  }),
];
