import { describe, expect, it, vi } from 'vitest';
import {
  adoptOld,
  clearHow,
  forgetKeys,
  forgetOthers,
  forgetSignedOut,
  howLeft,
  noteHow,
  unsavedKeys,
  unsentKey,
  unsentWords,
} from './storedKeys.ts';

const DEVICE = [
  'plimail.theme',
  'plimail.language',
  'plimail.clock',
  'plimail.mail.listWidth',
  'plimail.compose.size',
  'plimail-left-by',
];
const draft = (at: number, saved?: true) =>
  JSON.stringify({ draft: { to: [] }, at, ...(saved ? { saved } : {}) });

function fill() {
  for (const k of DEVICE) localStorage.setItem(k, 'x');
  localStorage.setItem('plimail-offline-user', 'a');
  localStorage.setItem('plimail.recipients.a', '[]');
  localStorage.setItem('plimail.searches.a', '[]');
  localStorage.setItem('plimail.notices.a', '{}');
  localStorage.setItem('plimail.compose.a.1', draft(1));
  localStorage.setItem('plimail.compose.a.2', draft(1, true));
  localStorage.setItem('plimail.chat.drafts.a.t1', JSON.stringify({ at: 1 }));
  localStorage.setItem('plimail.reminders.v1', '{}');
  localStorage.setItem('plimail.folders.collapsed', '["acc:Banque"]');
  localStorage.setItem('emoji-mart.frequently', '{}');
  localStorage.setItem('plimail.compose.recents', '[]');
  localStorage.setItem('plimail.a-key-of-tomorrow', 'x');
}
const left = () => Object.keys(localStorage).sort();

describe('what stays in localStorage', () => {
  it('when the user leaves: the choices about the device, and nothing nobody listed', () => {
    fill();
    forgetKeys('a', null);
    expect(left()).toEqual([...DEVICE, 'plimail-offline-user'].sort());
  });

  it('the texts asked to be kept stay with them', () => {
    fill();
    expect(unsavedKeys('a').sort()).toEqual(['plimail.chat.drafts.a.t1', 'plimail.compose.a.1']);
    forgetKeys('a', null, unsavedKeys('a'));
    expect(left()).toEqual(
      [...DEVICE, 'plimail-offline-user', 'plimail.chat.drafts.a.t1', 'plimail.compose.a.1'].sort(),
    );
  });

  it('when someone else is already there: only what belongs to the one who leaves', () => {
    fill();
    localStorage.setItem('plimail.compose.b.1', draft(1));
    localStorage.setItem('plimail.recipients.b', '[]');
    forgetKeys('a', 'b');
    expect(left().filter((k) => k.includes('.a.') || k.endsWith('.a'))).toEqual([]);
    expect(left()).toEqual(expect.arrayContaining(['plimail.compose.b.1', 'plimail.recipients.b']));
    expect(left()).toContain('plimail.folders.collapsed');
  });

  it('the key of a send under way goes where its copy goes: kept for its author, never shown to another', () => {
    const withKey = JSON.stringify({ at: 1, send: { key: 'k', fp: 'f', at: 1 } });
    localStorage.setItem('plimail.compose.a.s', withKey);
    localStorage.setItem('plimail.compose.b.s', withKey);
    // The one who left finds their copy with its key; the other user's copy is not theirs to keep.
    forgetOthers('a', true);
    expect(localStorage.getItem('plimail.compose.a.s')).toBe(withKey);
    expect(localStorage.getItem('plimail.compose.b.s')).toBeNull();
    // Texts dropped at sign-out: the key goes with them.
    forgetKeys('a', null);
    expect(localStorage.getItem('plimail.compose.a.s')).toBeNull();
  });

  it('when someone signs in: nothing of the others, theirs untouched', () => {
    fill();
    localStorage.setItem('plimail.compose.b.1', draft(1));
    forgetOthers('b', true);
    expect(left()).toEqual([...DEVICE, 'plimail-offline-user', 'plimail.compose.b.1'].sort());
    // The same user again: their own choices are not lost.
    localStorage.clear();
    fill();
    forgetOthers('a', false);
    expect(left()).toContain('plimail.folders.collapsed');
    expect(left()).not.toContain('plimail.compose.recents');
  });

  it('the reminders already closed and the address put off stay with their user, without content', () => {
    localStorage.setItem('plimail.reminders.a', '{}');
    localStorage.setItem('plimail.recoveryReminder.a', '1');
    localStorage.setItem('plimail.reminders.v1', '{}');
    forgetKeys('a', null);
    forgetOthers('b', true);
    forgetSignedOut();
    expect(left()).toEqual(['plimail.recoveryReminder.a', 'plimail.reminders.a']);
  });

  it('the reminders closed before they were kept per user are taken over once, by the user of this browser', () => {
    const old = JSON.stringify({ closed: { k: '2026-12-24T10:00:00.000Z' }, snoozed: {} });
    localStorage.setItem('plimail-offline-user', 'a');
    localStorage.setItem('plimail.reminders.v1', old);
    adoptOld('b');
    expect(left()).toEqual(['plimail-offline-user', 'plimail.reminders.v1']);
    adoptOld('a');
    expect(left()).toEqual(['plimail-offline-user', 'plimail.reminders.a']);
    expect(localStorage.getItem('plimail.reminders.a')).toBe(old);
    // Someone else's: not taken, and gone.
    localStorage.setItem('plimail.reminders.v1', '{}');
    forgetOthers('b', true);
    expect(left()).toEqual(['plimail-offline-user', 'plimail.reminders.a']);
  });

  it('a tab that holds something it cannot write down says so, and leaves nothing of it', () => {
    localStorage.setItem(unsentKey('a', 't2'), JSON.stringify({ at: 5 }));
    expect(unsentWords('a')).toEqual([{ tab: 't2', at: 5 }]);
    expect(unsavedKeys('a')).toEqual([]);
    forgetKeys('a', null, unsavedKeys('a'));
    expect(left()).toEqual([]);
  });

  it('nothing said of how the last one left means their texts are kept; a sign-out has the last word', () => {
    expect(howLeft()).toBe('keep');
    noteHow('keep');
    noteHow('drop');
    noteHow('keep');
    expect(howLeft()).toBe('drop');
    clearHow();
    expect(howLeft()).toBe('keep');
  });

  const DAY = 86_400_000;
  const CHAT = 'plimail.chat.drafts.a.t1';
  /** A mail and a message of the Messagerie, written at `at`. */
  const texts = (at: number) => {
    localStorage.setItem('plimail.compose.a.1', draft(at));
    localStorage.setItem(CHAT, JSON.stringify({ at, left: true, texts: [['c', 'Bonjour']] }));
  };

  it('a text waits for its author seven days from the day they left, whatever its own age', () => {
    vi.useFakeTimers();
    try {
      const day0 = Date.now();
      texts(day0 - 8 * DAY);
      localStorage.setItem('plimail.compose.a.saved', draft(day0, true));
      localStorage.setItem('plimail.compose.a.bad', '{nope');
      noteHow('keep');
      forgetSignedOut();
      const kept = [CHAT, 'plimail-left', 'plimail-left-at', 'plimail.compose.a.1'].sort();
      expect(left()).toEqual(kept);
      // Another tab says it again: the days do not start over.
      vi.setSystemTime(day0 + 6 * DAY);
      noteHow('keep');
      forgetSignedOut();
      expect(left()).toEqual(kept);
      vi.setSystemTime(day0 + 7 * DAY + 1);
      forgetSignedOut();
      expect(left().filter((k) => k.startsWith('plimail.'))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a text kept before the day was noted gets it at the first page, and seven days from there', () => {
    const now = Date.now();
    texts(now - 30 * DAY);
    localStorage.setItem('plimail-left', 'keep');
    forgetSignedOut(now);
    forgetSignedOut(now + 7 * DAY);
    expect(left()).toEqual(expect.arrayContaining([CHAT, 'plimail.compose.a.1']));
    forgetSignedOut(now + 7 * DAY + 1);
    expect(left()).toEqual(['plimail-left', 'plimail-left-at']);
  });

  it('a sign-in ends that count; someone else signing in drops the texts at once', () => {
    texts(Date.now());
    noteHow('keep');
    localStorage.setItem('plimail-left-at', '1');
    forgetOthers('a', false);
    clearHow();
    expect(left()).toEqual([CHAT, 'plimail.compose.a.1'].sort());
    noteHow('keep');
    forgetSignedOut();
    expect(left()).toContain('plimail.compose.a.1');
    forgetOthers('b', false);
    clearHow();
    expect(left()).toEqual([]);
  });

  it('the recent addresses and searches of before, which named nobody, are given to nobody', () => {
    for (const [remembered, me] of [
      ['a', 'a'],
      ['a', 'b'],
      ['', 'b'],
    ] as const) {
      localStorage.clear();
      if (remembered) localStorage.setItem('plimail-offline-user', remembered);
      localStorage.setItem('plimail.compose.recents', '[{"email":"x@y.test","name":null}]');
      localStorage.setItem('plimail.search.recent', '["facture"]');
      localStorage.setItem(`plimail.searches.${me}`, '["loyer"]');
      forgetOthers(me, remembered !== '' && remembered !== me);
      expect(left()).toEqual([...(remembered ? ['plimail-offline-user'] : []), `plimail.searches.${me}`]);
      expect(localStorage.getItem(`plimail.searches.${me}`)).toBe('["loyer"]');
    }
  });

  it('keeps the devices of the voice rooms, not the volume of each person', () => {
    localStorage.setItem('plimail.rooms.prefs', JSON.stringify({ micId: 'm', volumes: { mathieu: 0.2 } }));
    forgetKeys('a', null);
    expect(JSON.parse(localStorage.getItem('plimail.rooms.prefs') ?? '')).toEqual({ micId: 'm' });
  });
});
