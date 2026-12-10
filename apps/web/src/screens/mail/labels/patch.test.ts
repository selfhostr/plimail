import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { keys } from '../cache.ts';
import { patchLabels, withLabels } from './patch.ts';

const row = (id: string, labels?: string[]) => ({ id, ...(labels ? { labels } : {}) });

function client() {
  const qc = new QueryClient();
  qc.setQueryData([...keys.lists, { folder: 'INBOX' }], {
    pages: [{ messages: [row('m1', ['a']), row('m2'), row('m3', ['a', 'b'])], total: 3 }],
    pageParams: [0],
  });
  qc.setQueryData([...keys.threads, { id: 't' }], { messages: [row('m1', ['a']), row('m9', [])] });
  qc.setQueryData(keys.message('m1'), row('m1', ['a']));
  qc.setQueryData(['search.messages', { q: 'x' }], { messages: [row('m1', ['a'])] });
  return qc;
}

const listed = (qc: QueryClient) =>
  qc
    .getQueryData<{ pages: Array<{ messages: Array<{ id: string; labels?: string[] }> }> }>([
      ...keys.lists,
      { folder: 'INBOX' },
    ])
    ?.pages[0]?.messages.map((m) => [m.id, m.labels]);

describe('withLabels', () => {
  it('adds without repeating, removes, and treats no labels as an empty list', () => {
    expect(withLabels(['a'], { add: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(withLabels(['a', 'b'], { remove: ['a'] })).toEqual(['b']);
    expect(withLabels(undefined, { add: ['a'] })).toEqual(['a']);
  });
});

describe('patchLabels', () => {
  it('changes only the named messages, on every cached copy', () => {
    const qc = client();
    patchLabels(qc, ['m1', 'm2'], { add: ['b'], remove: ['a'] });
    expect(listed(qc)).toEqual([
      ['m1', ['b']],
      ['m2', ['b']],
      ['m3', ['a', 'b']],
    ]);
    expect(
      qc.getQueryData<{ messages: Array<{ labels?: string[] }> }>([...keys.threads, { id: 't' }])?.messages[0]
        ?.labels,
    ).toEqual(['b']);
    expect(qc.getQueryData<{ labels?: string[] }>(keys.message('m1'))?.labels).toEqual(['b']);
    expect(
      qc.getQueryData<{ messages: Array<{ labels?: string[] }> }>(['search.messages', { q: 'x' }])
        ?.messages[0]?.labels,
    ).toEqual(['b']);
  });

  it('puts back what it changed, and only that', () => {
    const qc = client();
    const undo = patchLabels(qc, ['m1'], { add: ['b'] });
    patchLabels(qc, ['m3'], { remove: ['a'] });
    undo();
    expect(listed(qc)).toEqual([
      ['m1', ['a']],
      ['m2', undefined],
      ['m3', ['b']],
    ]);
  });
});
