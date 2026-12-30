import { Preferences } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { effectivePreferences, normalizePreferencesPatch } from './preferences.ts';

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('normalizePreferencesPatch', () => {
  it('stores numbers sent for text keys as strings, as the old backend did', () => {
    expect(
      normalizePreferencesPatch({ pageSize: 50, syncInterval: 30, fontSize: 14, language: 'fr' }),
    ).toEqual({
      set: { pageSize: '50', syncInterval: '30', fontSize: '14', language: 'fr' },
    });
  });

  it('keeps upcomingEnabled as a boolean, and reads it as on until it is set', () => {
    expect(normalizePreferencesPatch({ upcomingEnabled: false })).toEqual({
      set: { upcomingEnabled: false },
    });
    expect(effectivePreferences({}).upcomingEnabled).toBeUndefined();
  });

  it('keeps tasksEnabled as a boolean, and reads it as off until it is set', () => {
    expect(normalizePreferencesPatch({ tasksEnabled: true })).toEqual({ set: { tasksEnabled: true } });
    expect(normalizePreferencesPatch({ tasksEnabled: 'false' })).toEqual({ set: { tasksEnabled: false } });
    expect(effectivePreferences({}).tasksEnabled).toBeUndefined();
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

  it('answers the first refusal of the old backend when several keys are bad', () => {
    const bad = {
      listSort: 'x',
      senderFavicons: 1,
      defaultSender: 5,
      darkEmailBodies: 'x',
      composeFontSize: '999px',
      composeFontFamily: '<>',
      readReceiptReply: 'sometimes',
      readReceiptRequestAlways: 'x',
      pgpAutoKeys: 'x',
      pgpAutoEncrypt: 'x',
      showSentToast: 'x',
      undoSend: 'x',
      autoOpenReplyDrafts: 'x',
    } as Record<string, unknown>;
    const order = [
      'autoOpenReplyDrafts',
      'undoSend',
      'showSentToast',
      'pgpAutoEncrypt',
      'pgpAutoKeys',
      'readReceiptRequestAlways',
      'readReceiptReply',
      'composeFontFamily',
      'composeFontSize',
      'darkEmailBodies',
      'defaultSender',
      'senderFavicons',
      'listSort',
    ];
    for (const key of order) {
      const r = normalizePreferencesPatch(bad) as { error: string };
      expect(r.error, key).toMatch(new RegExp(`^${key} must`));
      delete bad[key];
    }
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

  it('keeps the lock delays the apps offer, 20 and 60 minutes included', () => {
    for (const minutes of [0, 1, 5, 15, 20, 30, 60]) {
      expect(normalizePreferencesPatch({ autoLockMinutes: minutes })).toEqual({
        set: { autoLockMinutes: String(minutes) },
      });
    }
    expect(normalizePreferencesPatch({ autoLockMinutes: 10 })).toEqual({ set: {} });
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

  it('keeps the default text colour of new messages, the plain-text switch, and refuses a bad colour', () => {
    expect(normalizePreferencesPatch({ composeFontColor: '#D93025', plaintextEmail: true })).toEqual({
      set: { composeFontColor: '#d93025', plaintextEmail: true },
    });
    expect(normalizePreferencesPatch({ composeFontColor: '' })).toEqual({ set: { composeFontColor: '' } });
    expect(normalizePreferencesPatch({ composeFontColor: 'red' })).toMatchObject({
      error: expect.stringMatching(/^composeFontColor must/),
    });
    expect(Preferences.parse(effectivePreferences({ composeFontColor: '#d93025' }))).toMatchObject({
      composeFontColor: '#d93025',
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

/** What `preferences || patch::jsonb` leaves in the row. */
function patched(stored: Record<string, unknown>, body: Record<string, unknown>) {
  const result = normalizePreferencesPatch(body);
  if ('error' in result) throw new Error(result.error);
  return { ...stored, ...result.set };
}

/** How the old backend and frontend read the keys they know (auth.js, mail.js shouldBlockImages, store). */
function legacyView(p: Record<string, unknown>) {
  return {
    blocksImages: p.blockRemoteImages !== false,
    undoWindow: p.undoSend === false ? 0 : 10,
    replyDefault: p.replyDefault ?? 'reply',
    markReadBehavior: p.markReadBehavior ?? 'immediate',
    markReadDelay: Math.max(1, Math.min(10, Number.parseInt(String(p.markReadDelay ?? '1'), 10) || 1)),
    shortcuts: p.shortcuts,
  };
}

describe('frontend preference keys (#49)', () => {
  const legacy = {
    theme: 'selfhostr',
    blockRemoteImages: false,
    undoSend: false,
    replyDefault: 'replyAll',
    markReadBehavior: 'delay',
    markReadDelay: '3',
    shortcuts: { archive: 'a', reply: 'r' },
  };

  it('fills the old defaults when nothing is stored', () => {
    expect(effectivePreferences({})).toEqual({
      blockRemoteImages: true,
      remoteImages: 'ask',
      remoteImagesKnown: true,
      undoSend: true,
      undoSendDelay: 10,
      shortcutsEnabled: true,
      undoNotices: true,
      replyDefault: 'reply',
      markReadBehavior: 'immediate',
      markReadDelay: '1',
      groupByConversation: false,
      workingHours: { start: 8, end: 18 },
      eventReminderMinutes: 60,
    });
  });

  it('groups by conversation only when the user stored true: threadedView, the old key, never turns it on', () => {
    expect(effectivePreferences({ threadedView: true }).groupByConversation).toBe(false);
    expect(effectivePreferences({ groupByConversation: true }).groupByConversation).toBe(true);
    expect(effectivePreferences({ groupByConversation: 'yes' }).groupByConversation).toBe(false);
  });

  it('reads legacy-shaped JSON: new keys derived from the old ones, old keys as stored', () => {
    expect(effectivePreferences(legacy)).toEqual({
      ...legacy,
      remoteImages: 'always',
      remoteImagesKnown: true,
      undoSendDelay: 0,
      shortcutsEnabled: true,
      undoNotices: true,
      groupByConversation: false,
      workingHours: { start: 8, end: 18 },
      eventReminderMinutes: 60,
    });
  });

  it('writes the old key of each pair, so the old backend reads the same choice after a rollback', () => {
    const p = patched(legacy, { remoteImages: 'never', undoSendDelay: 30, shortcutsEnabled: false });
    expect(p).toMatchObject({
      remoteImages: 'never',
      blockRemoteImages: true,
      undoSendDelay: 30,
      undoSend: true,
    });
    expect(legacyView(p)).toEqual({ ...legacyView(legacy), blocksImages: true, undoWindow: 10 });
    expect(p.shortcuts).toEqual(legacy.shortcuts);
    expect(effectivePreferences(p)).toMatchObject({
      remoteImages: 'never',
      undoSendDelay: 30,
      shortcutsEnabled: false,
      replyDefault: 'replyAll',
      markReadBehavior: 'delay',
      markReadDelay: '3',
    });
    const off = patched(p, { remoteImages: 'always', undoSendDelay: 0 });
    expect(legacyView(off)).toMatchObject({ blocksImages: false, undoWindow: 0 });
  });

  it('round-trips the old encodings of markReadBehavior, markReadDelay and replyDefault', () => {
    const p = patched({}, { markReadBehavior: 'manual', markReadDelay: 7, replyDefault: 'replyAll' });
    expect(p).toEqual({ markReadBehavior: 'manual', markReadDelay: '7', replyDefault: 'replyAll' });
    expect(effectivePreferences(p)).toMatchObject(p);
  });

  it('lets the old key decide when the old backend changed it after the new one wrote the pair', () => {
    const fromNew = patched({}, { remoteImages: 'never', undoSendDelay: 5 });
    const thenOld = { ...fromNew, blockRemoteImages: false, undoSend: false };
    expect(effectivePreferences(thenOld)).toMatchObject({ remoteImages: 'always', undoSendDelay: 0 });
    const blockedAgain = {
      ...patched({}, { remoteImages: 'always', undoSendDelay: 0 }),
      blockRemoteImages: true,
      undoSend: true,
    };
    expect(effectivePreferences(blockedAgain)).toMatchObject({ remoteImages: 'ask', undoSendDelay: 10 });
  });

  it('the new key wins over the old one sent in the same body', () => {
    expect(normalizePreferencesPatch({ blockRemoteImages: true, remoteImages: 'always' })).toEqual({
      set: { blockRemoteImages: false, remoteImages: 'always' },
    });
    expect(normalizePreferencesPatch({ undoSend: true, undoSendDelay: 0 })).toEqual({
      set: { undoSend: false, undoSendDelay: 0 },
    });
  });

  it('refuses invalid new keys, ignores null', () => {
    expect(normalizePreferencesPatch({ remoteImages: 'sometimes' })).toEqual({
      error: 'remoteImages must be ask, always or never',
    });
    expect(normalizePreferencesPatch({ undoSendDelay: 15 })).toEqual({
      error: 'undoSendDelay must be 0, 5, 10 or 30',
    });
    expect(normalizePreferencesPatch({ undoSendDelay: '10' })).toEqual({
      error: 'undoSendDelay must be 0, 5, 10 or 30',
    });
    expect(normalizePreferencesPatch({ undoNotices: 'no' })).toEqual({
      error: 'undoNotices must be a boolean',
    });
    expect(normalizePreferencesPatch({ undoNotices: false })).toEqual({ set: { undoNotices: false } });
    expect(normalizePreferencesPatch({ remoteImagesKnown: 'no' })).toEqual({
      error: 'remoteImagesKnown must be a boolean',
    });
    expect(normalizePreferencesPatch({ remoteImagesKnown: false })).toEqual({
      set: { remoteImagesKnown: false },
    });
    expect(effectivePreferences({ remoteImagesKnown: false }).remoteImagesKnown).toBe(false);
    expect(normalizePreferencesPatch({ readingTheme: 'light' })).toEqual({ set: { readingTheme: 'light' } });
    expect(normalizePreferencesPatch({ readingTheme: 'sepia' })).toEqual({
      error: 'readingTheme must be light or dark',
    });
    expect(effectivePreferences({ readingTheme: 'dark' }).readingTheme).toBe('dark');
    expect(effectivePreferences({ readingTheme: 'sepia' }).readingTheme).toBeUndefined();
    expect(normalizePreferencesPatch({ shortcutsEnabled: 'yes' })).toEqual({
      error: 'shortcutsEnabled must be a boolean',
    });
    expect(
      normalizePreferencesPatch({ remoteImages: null, undoSendDelay: null, shortcutsEnabled: null }),
    ).toEqual({
      set: {},
    });
  });

  it('ignores a stored value outside the allowed set', () => {
    expect(effectivePreferences({ remoteImages: 'x', undoSendDelay: 7, markReadDelay: 'abc' })).toMatchObject(
      {
        remoteImages: 'ask',
        undoSendDelay: 10,
        markReadDelay: '1',
      },
    );
  });
});

describe('calendar preferences', () => {
  it('stores an IANA time zone and a week start', () => {
    expect(normalizePreferencesPatch({ calendarTimezone: 'Europe/Zurich', weekStart: 'sunday' })).toEqual({
      set: { calendarTimezone: 'Europe/Zurich', weekStart: 'sunday' },
    });
    expect(normalizePreferencesPatch({ calendarTimezone: 'UTC', weekStart: null })).toEqual({
      set: { calendarTimezone: 'UTC' },
    });
  });

  it('takes the default of the chat notifications, one of the four', () => {
    expect(normalizePreferencesPatch({ chatNotifications: 'computer' })).toEqual({
      set: { chatNotifications: 'computer' },
    });
    expect(normalizePreferencesPatch({ chatNotifications: 'fax' })).toEqual({
      error: 'chatNotifications must be all, computer, phone or none',
    });
  });

  it('refuses an unknown zone, an offset or another week start', () => {
    for (const calendarTimezone of ['Mars/Olympus', '+01:00', '', 'Europe/../etc', 42]) {
      expect(normalizePreferencesPatch({ calendarTimezone }), String(calendarTimezone)).toEqual({
        error: 'calendarTimezone must be an IANA time zone name',
      });
    }
    expect(normalizePreferencesPatch({ weekStart: 'friday' })).toEqual({
      error: 'weekStart must be monday, sunday or saturday',
    });
  });
});

describe('default calendar', () => {
  it('stores the id of the calendar a new event goes to, and an empty one to clear it', () => {
    expect(normalizePreferencesPatch({ defaultCalendarId: 'cal-1' })).toEqual({
      set: { defaultCalendarId: 'cal-1' },
    });
    expect(normalizePreferencesPatch({ defaultCalendarId: '' })).toEqual({ set: { defaultCalendarId: '' } });
  });
});

describe('account colours', () => {
  it('keeps showAccountColors as a boolean', () => {
    expect(normalizePreferencesPatch({ showAccountColors: false })).toEqual({
      set: { showAccountColors: false },
    });
    expect(normalizePreferencesPatch({ showAccountColors: true })).toEqual({
      set: { showAccountColors: true },
    });
  });
});

describe('keepConversationsTogether', () => {
  it('is a stored boolean the contract knows, left alone by groupByConversation', () => {
    expect(normalizePreferencesPatch({ keepConversationsTogether: false })).toEqual({
      set: { keepConversationsTogether: false },
    });
    expect(
      Preferences.safeParse(effectivePreferences({ keepConversationsTogether: false })).data,
    ).toMatchObject({
      keepConversationsTogether: false,
    });
    expect(effectivePreferences({}).keepConversationsTogether).toBeUndefined();
    // The apps' key keeps its default and its meaning.
    expect(effectivePreferences({ keepConversationsTogether: true }).groupByConversation).toBe(false);
  });
});

describe('sidebar account colours', () => {
  it('keeps showAllInboxes as a boolean, and the contract knows it', () => {
    expect(normalizePreferencesPatch({ showAllInboxes: false })).toEqual({ set: { showAllInboxes: false } });
    expect(Preferences.safeParse(effectivePreferences({ showAllInboxes: false })).data).toMatchObject({
      showAllInboxes: false,
    });
    expect(effectivePreferences({}).showAllInboxes).toBeUndefined();
  });

  it('keeps sidebarAccountColors as a boolean', () => {
    expect(normalizePreferencesPatch({ sidebarAccountColors: false })).toEqual({
      set: { sidebarAccountColors: false },
    });
  });
});

describe('folder order', () => {
  it('stores folderOrder { accountId: paths[] } as given', () => {
    const folderOrder = { a: ['Archive', 'INBOX'] };
    expect(normalizePreferencesPatch({ folderOrder })).toEqual({ set: { folderOrder } });
  });
});

describe('chat order', () => {
  it('stores chatOrder { teams, rooms } as given, personal to the user', () => {
    const chatOrder = { teams: ['t2', 't1'], rooms: ['r1'] };
    expect(normalizePreferencesPatch({ chatOrder })).toEqual({ set: { chatOrder } });
  });

  it('leaves chatOrder out of the answer when its shape is not the contract one', () => {
    expect(effectivePreferences({ chatOrder: ['t1'] })).not.toHaveProperty('chatOrder');
    expect(effectivePreferences({ chatOrder: { teams: ['t1'] } })).toHaveProperty('chatOrder', {
      teams: ['t1'],
    });
  });
});

describe('what the chat shows first', () => {
  it('stores people or channels, and drops anything else', () => {
    expect(normalizePreferencesPatch({ chatFirst: 'channels' })).toEqual({ set: { chatFirst: 'channels' } });
    expect(normalizePreferencesPatch({ chatFirst: 'bots' })).toEqual({ set: {} });
    expect(effectivePreferences({ chatFirst: 'channels' })).toHaveProperty('chatFirst', 'channels');
  });
});

describe('sender address', () => {
  it('keeps showSenderAddress as a boolean', () => {
    expect(normalizePreferencesPatch({ showSenderAddress: false })).toEqual({
      set: { showSenderAddress: false },
    });
  });
});

describe('upcoming calendar', () => {
  it('stores the id of the calendar the « À venir » tile lists, and an empty one for all of them', () => {
    expect(normalizePreferencesPatch({ upcomingCalendarId: 'cal-1' })).toEqual({
      set: { upcomingCalendarId: 'cal-1' },
    });
    expect(normalizePreferencesPatch({ upcomingCalendarId: '' })).toEqual({
      set: { upcomingCalendarId: '' },
    });
  });
});

describe('saved searches', () => {
  const id = '5B0D3C3E-2F43-4F6B-9A8E-0C1D2E3F4A5B';
  const ERROR = { error: 'savedSearches must be an array of { id, name, q }' };

  it('stores the trimmed entries, lower-case ids, and drops other fields', () => {
    expect(
      normalizePreferencesPatch({ savedSearches: [{ id, name: ' Invoices ', q: ' from:billing ', x: 1 }] }),
    ).toEqual({ set: { savedSearches: [{ id: id.toLowerCase(), name: 'Invoices', q: 'from:billing' }] } });
    expect(normalizePreferencesPatch({ savedSearches: [] })).toEqual({ set: { savedSearches: [] } });
    expect(normalizePreferencesPatch({ savedSearches: null })).toEqual({ set: {} });
  });

  it('refuses a malformed list', () => {
    const ok = { id, name: 'n', q: 'q' };
    const bad: unknown[] = [
      'x',
      { id, name: 'n', q: 'q' },
      [{ ...ok, id: 'nope' }],
      [ok, { ...ok, id: id.toLowerCase() }],
      [{ ...ok, name: ' ' }],
      [{ ...ok, name: 'n'.repeat(81) }],
      [{ ...ok, q: 'q'.repeat(501) }],
      [{ ...ok, q: 'a\nb' }],
      [{ ...ok, name: 3 }],
      Array.from({ length: 101 }, (_, i) => ({
        ...ok,
        id: `${id.slice(0, -3)}${String(i).padStart(3, '0')}`,
      })),
    ];
    for (const savedSearches of bad) {
      expect(
        normalizePreferencesPatch({ savedSearches }),
        JSON.stringify(savedSearches).slice(0, 60),
      ).toEqual(ERROR);
    }
  });

  it('is returned as stored', () => {
    const savedSearches = [{ id: id.toLowerCase(), name: 'Invoices', q: 'from:billing' }];
    expect(effectivePreferences({ savedSearches })).toMatchObject({ savedSearches });
  });
});

describe('notification sound', () => {
  it('keeps soundsEnabled as a boolean, and the contract knows it', () => {
    expect(normalizePreferencesPatch({ soundsEnabled: false })).toEqual({ set: { soundsEnabled: false } });
    expect(Preferences.safeParse(effectivePreferences({ soundsEnabled: false })).data).toMatchObject({
      soundsEnabled: false,
    });
  });

  it('stores the sound and the volume as text, and the contract knows both', () => {
    expect(normalizePreferencesPatch({ notificationSound: 'marimba', notificationVolume: 40 })).toEqual({
      set: { notificationSound: 'marimba', notificationVolume: '40' },
    });
    expect(
      Preferences.safeParse(effectivePreferences({ notificationSound: 'marimba', notificationVolume: '40' }))
        .data,
    ).toMatchObject({ notificationSound: 'marimba', notificationVolume: '40' });
  });
});

describe('reply templates', () => {
  const id = '5B0D3C3E-2F43-4F6B-9A8E-0C1D2E3F4A5B';
  const ERROR = { error: 'replyTemplates must be an array of { id, name, html }' };

  it('stores trimmed names and sanitized html, with lower-case ids', () => {
    const out = normalizePreferencesPatch({
      replyTemplates: [{ id, name: ' Merci ', html: '<p>Bonjour</p><script>alert(1)</script>', x: 1 }],
    });
    expect(out).toEqual({
      set: { replyTemplates: [{ id: id.toLowerCase(), name: 'Merci', html: '<p>Bonjour</p>' }] },
    });
    expect(normalizePreferencesPatch({ replyTemplates: [] })).toEqual({ set: { replyTemplates: [] } });
  });

  it('refuses a malformed list', () => {
    const ok = { id, name: 'n', html: '<p>x</p>' };
    const bad: unknown[] = [
      'x',
      [{ ...ok, id: 'nope' }],
      [ok, { ...ok, id: id.toLowerCase() }],
      [{ ...ok, name: ' ' }],
      [{ ...ok, name: 'n'.repeat(81) }],
      [{ ...ok, html: 3 }],
      [{ ...ok, html: 'x'.repeat(20_001) }],
      Array.from({ length: 51 }, (_, i) => ({
        ...ok,
        id: `${id.slice(0, -3)}${String(i).padStart(3, '0')}`,
      })),
    ];
    for (const replyTemplates of bad) {
      expect(
        normalizePreferencesPatch({ replyTemplates }),
        JSON.stringify(replyTemplates).slice(0, 60),
      ).toEqual(ERROR);
    }
  });
});

describe('hiddenFolders', () => {
  it('is kept as given and returned as stored', () => {
    const hiddenFolders = ['4b0f0d0e-0000-4000-8000-000000000001:Junk'];
    expect(normalizePreferencesPatch({ hiddenFolders })).toEqual({ set: { hiddenFolders } });
    expect(normalizePreferencesPatch({ hiddenFolders: [] })).toEqual({ set: { hiddenFolders: [] } });
    expect(effectivePreferences({ hiddenFolders })).toMatchObject({ hiddenFolders });
  });
});

describe('preferences imported from the previous app, read in the contract shape', () => {
  const A = '4b0f0d0e-0000-4000-8000-000000000001';
  const B = '4b0f0d0e-0000-4000-8000-000000000002';
  // The shapes an older user brings, with made-up values.
  const olderShapes = {
    theme: 'selfhostr',
    layout: 'comfortable',
    language: 'fr',
    aiActions: [{ id: 'a1', label: 'Résumer', prompt: 'Résume ce mail' }],
    folderOrder: { [A]: ['INBOX', 'Sent'] },
    showAppBadge: true,
    sidebarWidth: '280',
    syncInterval: 120,
    threadedView: false,
    hiddenFolders: { [A]: ['Junk', 'Newsletters/Old'], [B]: ['Spam'] },
    recentFolders: [{ path: 'INBOX', accountId: A }],
    imageWhitelist: { domains: ['example.test'], addresses: ['someone@example.test'] },
    lastCalendarId: 'cal-1',
    senderFavicons: true,
    autoLockMinutes: '15',
    darkEmailBodies: true,
    collapsedFolders: [`${A}:Archive`],
    conversationMode: 'off',
    expandedAccounts: { [A]: true, [B]: false },
    showFaviconBadge: false,
    blockRemoteImages: false,
    notificationSound: 'tritone',
  };

  it('answers what the contract says, so the frontend does not take the whole answer as broken', () => {
    expect(Preferences.safeParse(effectivePreferences(olderShapes)).success).toBe(true);
  });

  it('reads hiddenFolders { accountId: paths[] } as the accountId:path list', () => {
    expect(effectivePreferences({ hiddenFolders: { [A]: ['Junk', 3], [B]: 'oops' } }).hiddenFolders).toEqual([
      `${A}:Junk`,
    ]);
  });

  it.each([
    ['hiddenFolders', 'Junk'],
    ['imageWhitelist', ['example.test']],
    ['favoriteFolders', { [A]: ['INBOX'] }],
    ['folderOrder', ['INBOX']],
    ['listSort', [{ sort: 'date' }]],
    ['savedSearches', { a: 'from:x' }],
    ['weekStart', 'tuesday'],
    ['theme', 3],
    ['threadedView', 'yes'],
    ['sidebarWidth', { px: 280 }],
    ['defaultSender', ['account:x']],
    ['calendarTimezone', 120],
  ])('leaves %s out when its shape is not the contract one, and keeps it stored', (key, value) => {
    const stored = { [key]: value };
    expect(effectivePreferences(stored)).not.toHaveProperty(key);
    expect(stored).toEqual({ [key]: value });
  });

  it('returns the keys the contract does not know as stored, numbers kept as strings', () => {
    expect(effectivePreferences(olderShapes)).toMatchObject({
      aiActions: olderShapes.aiActions,
      folderOrder: olderShapes.folderOrder,
      expandedAccounts: olderShapes.expandedAccounts,
      recentFolders: olderShapes.recentFolders,
      collapsedFolders: olderShapes.collapsedFolders,
      sidebarWidth: '280',
      autoLockMinutes: '15',
      imageWhitelist: olderShapes.imageWhitelist,
    });
  });
});

describe('notification rules (notifyVips, mutedThreads, quietHours)', () => {
  const VIPS = { error: 'notifyVips must be a list of addresses' };
  const THREADS = { error: 'mutedThreads must be a list of { id, subject }' };
  const QUIET = { error: 'quietHours must be { enabled, start, end, days, timezone }' };
  const quiet = { enabled: true, start: '22:00', end: '07:00', days: [5, 6], timezone: 'Europe/Zurich' };

  it('notifyVips: trimmed, lower case, no brackets, repeats dropped', () => {
    expect(
      normalizePreferencesPatch({ notifyVips: [' Boss@Example.ORG ', '<boss@example.org>', 'a@b.c'] }),
    ).toEqual({
      set: { notifyVips: ['boss@example.org', 'a@b.c'] },
    });
    expect(normalizePreferencesPatch({ notifyVips: [] })).toEqual({ set: { notifyVips: [] } });
    expect(normalizePreferencesPatch({ notifyVips: null })).toEqual({ set: {} });
  });

  it('notifyVips: refuses a non-address, a long one and more than 500', () => {
    for (const notifyVips of ['a@b', ['nope'], ['a b@c.d'], [3], [`${'x'.repeat(320)}@b.c`]]) {
      expect(normalizePreferencesPatch({ notifyVips }), JSON.stringify(notifyVips)).toEqual(VIPS);
    }
    const many = Array.from({ length: 501 }, (_, i) => `u${i}@example.org`);
    expect(normalizePreferencesPatch({ notifyVips: many })).toEqual(VIPS);
    expect(normalizePreferencesPatch({ notifyVips: many.slice(0, 500) })).toHaveProperty('set.notifyVips');
  });

  it('mutedThreads: keeps { id, subject }, cuts the subject to 200, the last entry of an id wins', () => {
    const long = 'é'.repeat(250);
    expect(
      normalizePreferencesPatch({
        mutedThreads: [
          { id: '<a@x>', subject: 'old', extra: 1 },
          { id: 'b', subject: long },
          { id: '<a@x>', subject: 'new' },
        ],
      }),
    ).toEqual({
      set: {
        mutedThreads: [
          { id: 'b', subject: 'é'.repeat(200) },
          { id: '<a@x>', subject: 'new' },
        ],
      },
    });
  });

  it('mutedThreads: refuses a bad entry and more than 1000', () => {
    for (const mutedThreads of [
      {},
      [null],
      [{ id: '', subject: '' }],
      [{ id: 3, subject: '' }],
      [{ id: 'a' }],
      [{ id: 'a\nb', subject: '' }],
      [{ id: 'x'.repeat(999), subject: '' }],
    ]) {
      expect(normalizePreferencesPatch({ mutedThreads }), JSON.stringify(mutedThreads)).toEqual(THREADS);
    }
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: `t${i}`, subject: '' }));
    expect(normalizePreferencesPatch({ mutedThreads: many })).toEqual(THREADS);
    expect(normalizePreferencesPatch({ mutedThreads: many.slice(0, 1000) })).toHaveProperty(
      'set.mutedThreads',
    );
  });

  it('quietHours: keeps the five keys', () => {
    expect(normalizePreferencesPatch({ quietHours: { ...quiet, extra: true } })).toEqual({
      set: { quietHours: quiet },
    });
    const empty = { ...quiet, enabled: false, days: [] };
    expect(normalizePreferencesPatch({ quietHours: empty })).toEqual({ set: { quietHours: empty } });
    expect(normalizePreferencesPatch({ quietHours: null })).toEqual({ set: {} });
  });

  it('quietHours: refuses bad times, days, zones and shapes', () => {
    for (const over of [
      { enabled: 'yes' },
      { start: '7:00' },
      { end: '24:00' },
      { start: '12:60' },
      { days: [7] },
      { days: [1, 1] },
      { days: [1.5] },
      { days: 'weekdays' },
      { timezone: '+01:00' },
      { timezone: 'Mars/Olympus' },
    ]) {
      expect(normalizePreferencesPatch({ quietHours: { ...quiet, ...over } }), JSON.stringify(over)).toEqual(
        QUIET,
      );
    }
    expect(normalizePreferencesPatch({ quietHours: [] })).toEqual(QUIET);
    expect(normalizePreferencesPatch({ quietHours: 'on' })).toEqual(QUIET);
  });

  it('checks savedSearches first, then the three keys in order', () => {
    expect(normalizePreferencesPatch({ notifyVips: 'x', mutedThreads: 'x', quietHours: 'x' })).toEqual(VIPS);
    expect(normalizePreferencesPatch({ mutedThreads: 'x', quietHours: 'x' })).toEqual(THREADS);
    expect(normalizePreferencesPatch({ savedSearches: 'x', notifyVips: 'x' })).toEqual({
      error: 'savedSearches must be an array of { id, name, q }',
    });
  });
});

describe('eventReminderMinutes', () => {
  it('reads 60 for a user who never set it, or whose value is not a choice', () => {
    expect(effectivePreferences({}).eventReminderMinutes).toBe(60);
    expect(effectivePreferences({ eventReminderMinutes: 7 }).eventReminderMinutes).toBe(60);
    expect(effectivePreferences({ eventReminderMinutes: '15' }).eventReminderMinutes).toBe(60);
  });

  it('keeps each choice, 0 (off) included, and reads it back', () => {
    for (const m of [0, 5, 10, 15, 30, 60, 120, 1440]) {
      expect(normalizePreferencesPatch({ eventReminderMinutes: m })).toEqual({
        set: { eventReminderMinutes: m },
      });
      expect(effectivePreferences({ eventReminderMinutes: m }).eventReminderMinutes).toBe(m);
    }
  });

  it('stores null as 0, so off stays off instead of falling back to the default', () => {
    expect(normalizePreferencesPatch({ eventReminderMinutes: null })).toEqual({
      set: { eventReminderMinutes: 0 },
    });
  });

  it.each([7, -5, 2000, '60', true, 60.5])('refuses %j', (eventReminderMinutes) => {
    expect(normalizePreferencesPatch({ eventReminderMinutes })).toEqual({
      error: 'eventReminderMinutes must be one of 0, 5, 10, 15, 30, 60, 120, 1440',
    });
  });

  it('leaves it unchanged when the patch does not name it', () => {
    expect(normalizePreferencesPatch({ weekStart: 'sunday' })).toEqual({ set: { weekStart: 'sunday' } });
  });
});

describe('workingHours', () => {
  it('reads 8 to 18 for a user who never set it', () => {
    expect(effectivePreferences({}).workingHours).toEqual({ start: 8, end: 18 });
    expect(effectivePreferences({ workingHours: { start: 18, end: 8 } }).workingHours).toEqual({
      start: 8,
      end: 18,
    });
  });

  it('keeps a changed value, whole hours, and returns it', () => {
    const patch = normalizePreferencesPatch({ workingHours: { start: 9, end: 17, extra: 1 } });
    expect(patch).toEqual({ set: { workingHours: { start: 9, end: 17 } } });
    expect(effectivePreferences({ workingHours: { start: 9, end: 17 } }).workingHours).toEqual({
      start: 9,
      end: 17,
    });
    expect(normalizePreferencesPatch({ workingHours: { start: 0, end: 24 } })).toEqual({
      set: { workingHours: { start: 0, end: 24 } },
    });
  });

  it.each([
    { start: 18, end: 8 },
    { start: 8, end: 8 },
    { start: -1, end: 8 },
    { start: 8, end: 25 },
    { start: 8.5, end: 18 },
    { start: '8', end: 18 },
    { start: 8 },
    [8, 18],
    'work',
  ])('refuses %j', (workingHours) => {
    expect(normalizePreferencesPatch({ workingHours })).toEqual({
      error: 'workingHours must be { start, end } in whole hours, 0 <= start < end <= 24',
    });
  });
});
