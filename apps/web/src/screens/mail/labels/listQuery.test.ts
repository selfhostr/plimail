import { describe, expect, it } from 'vitest';
import { sortable } from '../listSort.ts';
import { listQuery } from '../queries.ts';

describe("a label's list", () => {
  it('names no folder, so the server spans every folder but Trash and Junk', () => {
    const q = listQuery({ folder: 'INBOX', label: 'l1' }, true);
    expect(q).toMatchObject({ label: 'l1', threaded: 'true' });
    expect(q).not.toHaveProperty('folder');
    expect(q).not.toHaveProperty('accountId');
  });

  it('has no sort menu, whose « Tout marquer comme lu » would act on the inboxes', () => {
    expect(sortable({ label: 'l1' }, false)).toBe(false);
    expect(sortable({}, false)).toBe(true);
  });
});
