import { afterEach, describe, expect, it, vi } from 'vitest';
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

  const file = (content: string) => ({
    id: 'f',
    filename: 'plan.pdf',
    contentType: 'application/pdf',
    size: 3,
    content,
  });

  it('reads back exactly what was kept, files included', () => {
    const full = { ...draft, attachments: [file('AAAA')], pointer: { uid: 3, folder: 'D', accountId: 'a' } };
    keepLocal('u', 'd', full);
    expect(readLocal('u', 'd')?.draft).toEqual(full);
    // The files are the same, the text is not: the copy follows.
    keepLocal('u', 'd', { ...full, text: 'suite', subject: '"}' });
    expect(readLocal('u', 'd')?.draft).toEqual({ ...full, text: 'suite', subject: '"}' });
  });

  it('writes the files out once, not at each pause', () => {
    const attachments = [file('AAAA')];
    keepLocal('u', 'd', { ...draft, attachments });
    const stringify = vi.spyOn(JSON, 'stringify');
    keepLocal('u', 'd', { ...draft, attachments, text: 'suite' });
    expect(stringify.mock.calls.some(([v]) => JSON.stringify(v).includes('AAAA'))).toBe(false);
    stringify.mockRestore();
  });

  it('keeps the last text when the pictures in it are too large for the browser, and names them', () => {
    const big = 'A'.repeat(7_000_000);
    keepLocal('u', 'd', draft);
    const html = `<p>dernier <img src="data:image/png;base64,${big}" alt="capture.png">mot</p>`;
    expect(keepLocal('u', 'd', { ...draft, html, text: 'dernier mot' })).toBe(true);
    const entry = readLocal('u', 'd');
    expect(entry?.draft).toMatchObject({ html: '<p>dernier mot</p>', text: 'dernier mot', pointer: null });
    expect(entry?.missingFiles).toEqual(['capture.png']);
  });
});
