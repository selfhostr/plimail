import { describe, expect, it } from 'vitest';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import type { Row } from './cache.ts';
import { buildItems, entries, type Item } from './items.ts';

const now = new Date(2026, 10, 30, 12, 0);
const G3 = '<g3@selfhostr.test>';
const rows = mail.threadedList(now, {}).messages as Row[];

function describeItems(items: Item[]) {
  return items.map((it) => {
    if (it.kind === 'day') return `# ${it.label}`;
    if (it.kind !== 'row') return `[${it.kind}]`;
    return `${it.row.from_name}${it.count > 1 ? ` (${it.count})` : ''}`;
  });
}

describe('buildItems', () => {
  it('heads each day group once, in the order the server sent the rows', () => {
    expect(describeItems(buildItems(rows, { now }))).toEqual([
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

  it('keeps a conversation to one row: its other mails are not entries for j and k', () => {
    const items = buildItems(rows, { now });
    const thread = items.find((it) => it.kind === 'row' && it.count > 1);
    expect(thread?.kind === 'row' && thread.threadId).toBe(G3);
    expect(
      entries(items)
        .map((e) => e.id)
        .slice(0, 2),
    ).toEqual([id(7001), id(7101)]);
    expect(entries(items).some((e) => e.id === id(7002) || e.id === id(7003))).toBe(false);
  });

  it('drops a row a later page repeats', () => {
    const repeated = [...rows, rows[1] as Row];
    expect(buildItems(repeated, { now }).filter((it) => it.kind === 'row')).toHaveLength(rows.length);
  });
});
