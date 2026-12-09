// Réglages > Courrier indésirable: the junk filter's settings, what it learned and its journal, in memory.
import { route } from '@plimail/client';
import type { JunkFilterLogEntry, JunkFilterSettings } from '@plimail/contract';
import type { z } from 'zod';

import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

type Settings = z.infer<typeof JunkFilterSettings>;
type LogEntry = z.infer<typeof JunkFilterLogEntry>;

const initial = (): Settings => ({
  enabled: false,
  threshold: 0.95,
  model: { spamExamples: 0, hamExamples: 0, minExamples: 10, learned: false, lastLearnedAt: null },
});

const entries = (): LogEntry[] => [
  {
    id: '2',
    at: '2026-12-07T09:30:00.000Z',
    accountId: fx.accounts[0]?.id ?? '',
    messageId: null,
    fromEmail: 'promo@deals.example',
    subject: 'Bonus crypto exclusif',
    score: 0.991,
    outcome: 'moved',
    folder: 'Junk',
    overturnedAt: null,
  },
  {
    id: '1',
    at: '2026-12-06T18:02:00.000Z',
    accountId: fx.accounts[0]?.id ?? '',
    messageId: null,
    fromEmail: 'news@shop.example',
    subject: 'Soldes de fin d’année',
    score: 0.962,
    outcome: 'moved',
    folder: 'Junk',
    overturnedAt: '2026-12-06T19:00:00.000Z',
  },
];

let state = initial();
let log = entries();
/** Message ids the filter moved, with their score. */
export const autoJunked = new Map<string, number>();
export const junkSaves: Record<string, unknown>[] = [];
export const junkCalls = { learn: 0 };

export function resetJunkMocks() {
  state = initial();
  log = entries();
  autoJunked.clear();
  junkSaves.length = 0;
  junkCalls.learn = 0;
}

export function setJunkState(next: Partial<Settings>) {
  state = { ...state, ...next };
}

export const junkHandlers = [
  mockRoute(route('junkFilter.getSettings'), () => state),
  mockRoute(route('junkFilter.updateSettings'), async ({ request }) => {
    const b = await body<Partial<Settings>>(request);
    junkSaves.push(b);
    state = { ...state, ...b };
    return state;
  }),
  mockRoute(route('junkFilter.learnFromFolders'), () => {
    junkCalls.learn++;
    const model = { ...state.model, spamExamples: 42, hamExamples: 120, learned: true };
    model.lastLearnedAt = '2026-12-07T10:00:00.000Z';
    state = { ...state, model };
    return { added: { spam: 42, ham: 120 }, model };
  }),
  mockRoute(route('junkFilter.forget'), () => {
    state = { ...state, model: initial().model };
    return state;
  }),
  mockRoute(route('junkFilter.log'), () => ({ entries: log })),
  mockRoute(route('junkFilter.messageVerdict'), ({ params }) => {
    const id = String(params.id);
    const score = autoJunked.get(id);
    if (score === undefined) return id ? { autoJunk: null } : fail(404, 'Message not found');
    return { autoJunk: { score, at: '2026-12-07T09:30:00.000Z' } };
  }),
];
