import { describe, expect, it } from 'vitest';
import { InsertedRows } from './inserted.ts';
import type { MessageRow } from './rows.ts';

const entry = (uid: number) => ({ id: `id-${uid}`, row: { uid } as MessageRow });

describe('InsertedRows', () => {
  it('a first fill of 50 000 rows holds only the newest 20, in whatever order the batches wrote them', () => {
    const rows = new InsertedRows({ keepAll: false, newest: 20 });
    // newest batch first, each batch in ascending UID order, as the sync writes them
    for (let hi = 50_000; hi > 0; hi -= 100) for (let uid = hi - 99; uid <= hi; uid++) rows.add(entry(uid));
    expect(rows.count).toBe(50_000);
    expect(rows.rows).toHaveLength(20);
    expect(rows.rows.map((r) => r.row.uid).sort((a, b) => b - a)).toEqual(
      Array.from({ length: 20 }, (_, i) => 50_000 - i),
    );
  });

  it('an incremental sync keeps every row: the rules and the announcement need them all', () => {
    const rows = new InsertedRows({ keepAll: true, newest: 20 });
    for (let uid = 1; uid <= 500; uid++) rows.add(entry(uid));
    expect(rows.count).toBe(500);
    expect(rows.rows).toHaveLength(500);
  });
});
