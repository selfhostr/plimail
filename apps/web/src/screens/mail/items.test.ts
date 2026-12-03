import { describe, expect, it } from 'vitest';
import { accounts, id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import type { Row, ThreadMsg } from './cache.ts';
import { buildItems, entries, type Item, type ThreadState } from './items.ts';

const now = new Date(2026, 10, 30, 12, 0);
const G3 = '<g3@selfhostr.test>';
const rows = mail.threadedList(now, {}).messages as Row[];
const threadMessages = mail.thread(now, G3).messages as ThreadMsg[];

function describeItems(items: Item[]) {
  return items.map((it) => {
    if (it.kind === 'day') return `# ${it.label}`;
    if (it.kind === 'row') return `${it.row.from_name}${it.count > 1 ? ` (${it.count})` : ''}`;
    if (it.kind === 'child') return `  └ ${it.msg.from_name}: ${it.msg.subject}`;
    return `  └ ${it.status}`;
  });
}

const closed = { now, expanded: new Set<string>(), threads: new Map<string, ThreadState>(), unified: true };

describe('buildItems', () => {
  it('heads each day group once, in the order the server sent the rows', () => {
    expect(describeItems(buildItems(rows, closed))).toEqual([
      "# Aujourd'hui",
      'Mathieu (3)',
      'Banque Raiffeisen',
      'La Poste',
      'Recraft',
      '# Plus anciens',
      'Sophie Martin',
      'Board Game Arena',
      'Vercel',
    ]);
  });

  it('shows the other messages of an open thread under it, newest first', () => {
    const items = buildItems(rows, {
      ...closed,
      expanded: new Set([G3]),
      threads: new Map([[G3, { status: 'success', messages: threadMessages }]]),
    });
    expect(describeItems(items).slice(1, 4)).toEqual([
      'Mathieu (3)',
      '  └ Noé: Re: shadow run G3',
      '  └ Mathieu: shadow run G3',
    ]);
    expect(
      entries(items)
        .map((e) => e.id)
        .slice(0, 4),
    ).toEqual([id(7001), id(7002), id(7003), id(7101)]);
  });

  it('keeps an open thread to the row’s account outside the unified view', () => {
    const elsewhere = { ...threadMessages[0], id: id(7999), account_id: accounts[0]?.id } as ThreadMsg;
    const items = buildItems(rows, {
      ...closed,
      unified: false,
      expanded: new Set([G3]),
      threads: new Map([[G3, { status: 'success', messages: [elsewhere, ...threadMessages] }]]),
    });
    expect(items.some((it) => it.kind === 'child' && it.msg.id === id(7999))).toBe(false);
    const unified = buildItems(rows, {
      ...closed,
      expanded: new Set([G3]),
      threads: new Map([[G3, { status: 'success', messages: [elsewhere, ...threadMessages] }]]),
    });
    expect(unified.some((it) => it.kind === 'child' && it.msg.id === id(7999))).toBe(true);
  });

  it('says when an open thread is loading or failed', () => {
    const items = buildItems(rows, {
      ...closed,
      expanded: new Set([G3]),
      threads: new Map([[G3, { status: 'error' }]]),
    });
    expect(describeItems(items)[2]).toBe('  └ error');
  });

  it('drops a row a later page repeats', () => {
    const repeated = [...rows, rows[1] as Row];
    expect(buildItems(repeated, closed).filter((it) => it.kind === 'row')).toHaveLength(rows.length);
  });
});
