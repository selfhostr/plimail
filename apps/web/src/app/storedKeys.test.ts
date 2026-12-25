import { describe, expect, it } from 'vitest';
import {
  adoptOldReminders,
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

  it('when someone signs in: nothing of the others, theirs untouched', () => {
    fill();
    localStorage.setItem('plimail.compose.b.1', draft(1));
    forgetOthers('b', true);
    expect(left()).toEqual([...DEVICE, 'plimail-offline-user', 'plimail.compose.b.1'].sort());
    // The same user again: their own choices are not lost, the lists of before are.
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
    adoptOldReminders('b');
    expect(left()).toEqual(['plimail-offline-user', 'plimail.reminders.v1']);
    adoptOldReminders('a');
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

  it('with nobody signed in, a text waits for its author seven days', () => {
    const now = Date.now();
    localStorage.setItem('plimail.compose.a.old', draft(now - 8 * 86_400_000));
    localStorage.setItem('plimail.compose.a.new', draft(now - 6 * 86_400_000));
    localStorage.setItem('plimail.compose.a.saved', draft(now, true));
    localStorage.setItem('plimail.compose.a.bad', '{nope');
    localStorage.setItem('plimail.theme', 'light');
    forgetSignedOut(now);
    expect(left()).toEqual(['plimail.compose.a.new', 'plimail.theme']);
  });

  it('keeps the devices of the voice rooms, not the volume of each person', () => {
    localStorage.setItem('plimail.rooms.prefs', JSON.stringify({ micId: 'm', volumes: { mathieu: 0.2 } }));
    forgetKeys('a', null);
    expect(JSON.parse(localStorage.getItem('plimail.rooms.prefs') ?? '')).toEqual({ micId: 'm' });
  });
});
