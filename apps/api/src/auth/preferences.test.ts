import { describe, expect, it } from 'vitest';
import { normalizePreferencesPatch } from './preferences.ts';

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('normalizePreferencesPatch', () => {
  it('stores numbers sent for text keys as strings, as the old backend did', () => {
    expect(
      normalizePreferencesPatch({ pageSize: 50, syncInterval: 30, fontSize: 14, language: 'fr' }),
    ).toEqual({
      set: { pageSize: '50', syncInterval: '30', fontSize: '14', language: 'fr' },
    });
  });

  it('ignores unknown keys and null values', () => {
    expect(normalizePreferencesPatch({ nope: 1, theme: null, font: null })).toEqual({ set: {} });
  });

  it('refuses non-boolean strict booleans, senderFavicons even when null', () => {
    expect(normalizePreferencesPatch({ undoSend: 'yes' })).toEqual({ error: 'undoSend must be a boolean' });
    expect(normalizePreferencesPatch({ senderFavicons: null })).toEqual({
      error: 'senderFavicons must be a boolean',
    });
    expect(normalizePreferencesPatch({ senderFavicons: false })).toEqual({ set: { senderFavicons: false } });
  });

  it('normalizes enumerations and ranges, dropping what is invalid', () => {
    const r = normalizePreferencesPatch({
      theme: 'nord',
      replyDefault: 'forward',
      sidebarWidth: '250',
      markReadDelay: 11,
      autoLockMinutes: 15,
      folderSyncInterval: 1800,
      hoverActionSet: ['move', 'star', 'bogus'],
      timeFormat: '24',
    });
    expect(r).toEqual({
      set: {
        theme: 'system',
        sidebarWidth: '250',
        autoLockMinutes: '15',
        folderSyncInterval: '1800',
        hoverActionSet: ['star', 'move'],
        timeFormat: '24',
      },
    });
  });

  it('checks the compose font, the default sender and the list sort', () => {
    expect(
      normalizePreferencesPatch({ composeFontFamily: 'Arial, "Helvetica"', composeFontSize: '14px' }),
    ).toEqual({
      set: { composeFontFamily: "Arial, 'Helvetica'", composeFontSize: '14px' },
    });
    expect(normalizePreferencesPatch({ composeFontSize: '7px' })).toMatchObject({
      error: expect.any(String),
    });
    expect(normalizePreferencesPatch({ defaultSender: `alias:${UUID}:${UUID}` })).toEqual({
      set: { defaultSender: `alias:${UUID}:${UUID}` },
    });
    expect(normalizePreferencesPatch({ defaultSender: 'me' })).toMatchObject({ error: expect.any(String) });
    expect(
      normalizePreferencesPatch({
        listSort: {
          [`${UUID}:INBOX`]: { sort: 'from', dir: 'asc', starredFirst: false },
          'all:Sent': { sort: 'date', dir: 'desc', starredFirst: false },
        },
      }),
    ).toEqual({
      set: { listSort: { [`${UUID}:INBOX`]: { sort: 'from', dir: 'asc', starredFirst: false } } },
    });
    expect(normalizePreferencesPatch({ listSort: { 'x:INBOX': {} } })).toMatchObject({
      error: expect.any(String),
    });
  });

  it('bounds AI actions', () => {
    const r = normalizePreferencesPatch({
      aiActions: [
        { id: 'a', label: 'b', prompt: 'c' },
        { id: 'missing-label', prompt: 'x' },
      ],
    });
    expect(r).toEqual({ set: { aiActions: [{ id: 'a', label: 'b', prompt: 'c' }] } });
  });
});
