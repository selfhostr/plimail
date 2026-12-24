import { afterEach, describe, expect, it } from 'vitest';
import { emptyDraft } from './draft.ts';
import { dropLocal, keepLocal, listLocal, readLocal } from './localDraft.ts';

const draft = { ...emptyDraft('account:a'), subject: 'Secret', html: '<p>1234</p>', text: '1234' };

afterEach(() => {
  dropLocal('u', 'd');
  localStorage.clear();
});

describe('the copy of a message in this browser', () => {
  it('keeps the choice to sign across a reload', () => {
    keepLocal('u', 'd', { ...draft, sign: true });
    expect(listLocal('u')[0]?.entry.draft.sign).toBe(true);
  });

  it('is not written for a message to be encrypted, and the one there goes', () => {
    keepLocal('u', 'd', draft);
    expect(localStorage).toHaveLength(1);
    keepLocal('u', 'd', { ...draft, encrypt: true });
    expect(localStorage).toHaveLength(0);
    // This page still has it (the lock screen came over it), its own user only.
    expect(readLocal('u', 'd')?.draft).toMatchObject({ subject: 'Secret', encrypt: true });
    expect(readLocal('other', 'd')).toBeNull();
    keepLocal('u', 'd', { ...draft, encrypt: false });
    expect(localStorage).toHaveLength(1);
    dropLocal('u', 'd');
    expect(readLocal('u', 'd')).toBeNull();
  });
});
