import { describe, expect, it } from 'vitest';
import { emptyFilter, filterProblem, fromDraft, type SieveFilterT, toDraft } from './serverFilterModel.ts';

const filters: SieveFilterT[] = [
  {
    name: 'Tout',
    logic: 'any',
    conditions: [
      { field: 'recipient', operator: 'not_contains', value: 'moi' },
      { field: 'header', headerName: 'x-spam', operator: 'equals', value: 'yes' },
      { field: 'size', operator: 'over', value: '10M' },
      { field: 'size', operator: 'under', value: '200' },
    ],
    actions: [
      { type: 'addflag', flag: '\\Seen' },
      { type: 'addflag', flag: '\\Flagged' },
      { type: 'addflag', flag: '$Work' },
      { type: 'fileinto', folder: 'A/B' },
      { type: 'redirect', address: 'a@b.example', copy: true },
      { type: 'redirect', address: 'c@d.example', copy: false },
      { type: 'discard' },
    ],
    stop: true,
    enabled: false,
  },
];

describe('server filter drafts', () => {
  it('give back the same filter after a trip through the form', () => {
    for (const f of filters) expect(fromDraft(toDraft(f))).toEqual(f);
  });

  it('show gigabytes in megabytes', () => {
    const d = toDraft({
      ...emptyFilterFilter(),
      conditions: [{ field: 'size', operator: 'over', value: '2G' }],
    });
    expect(d.conditions[0]).toMatchObject({ value: '2048', unit: 'M' });
  });

  it('refuse an empty value, a bad size, a redirect home and too many redirects', () => {
    const d = emptyFilter();
    expect(filterProblem(d, [])).toMatch(/vide/);
    d.conditions[0] = {
      ...d.conditions[0],
      field: 'size',
      operator: 'over',
      value: '0',
      headerName: '',
      unit: 'K',
    };
    expect(filterProblem(d, [])).toMatch(/taille/);
    d.conditions[0] = { ...d.conditions[0], value: '5' };
    d.actions = [{ kind: 'forward', value: 'Me@Home.example' }];
    expect(filterProblem(d, ['me@home.example'])).toMatch(/même boîte/);
    d.actions = Array.from({ length: 5 }, (_, i) => ({ kind: 'forward' as const, value: `a${i}@b.example` }));
    expect(filterProblem(d, [])).toMatch(/4 adresses/);
    d.actions = [{ kind: 'markRead', value: '' }];
    expect(filterProblem(d, [])).toBeNull();
  });
});

function emptyFilterFilter(): SieveFilterT {
  return fromDraft({ ...emptyFilter(), actions: [{ kind: 'discard', value: '' }] });
}
