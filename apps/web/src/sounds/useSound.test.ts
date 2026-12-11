import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFS_KEY } from '../settings/prefs.ts';
import { QUIET_AFTER_LOAD_MS } from './policy.ts';
import * as sounds from './sounds.ts';
import { noteInteraction, soundForEvent, soundForSent } from './useSound.ts';

const client = (prefs: object) => {
  const q = new QueryClient();
  q.setQueryData(PREFS_KEY, prefs);
  return q;
};

let at = Date.now();
beforeEach(() => {
  // Past the quiet start of the page, and a fresh burst window for every test.
  at += QUIET_AFTER_LOAD_MS + 60_000;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  noteInteraction();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('soundForEvent', () => {
  it('plays the chosen sound at the chosen volume when mail to alert about arrives', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    soundForEvent(client({ notificationSound: 'marimba', notificationVolume: '40' }), {
      type: 'new_messages',
      alertCount: 2,
    });
    await vi.waitFor(() => expect(play).toHaveBeenCalledWith('marimba', 40));
  });

  it('plays once for several events at the same time', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    const q = client({});
    for (let i = 0; i < 5; i++) soundForEvent(q, { type: 'new_messages', alertCount: 1 });
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('stays silent when nothing is worth an alert, for other events and when sounds are off', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    soundForEvent(client({}), { type: 'new_messages', alertCount: 0 });
    soundForEvent(client({}), { type: 'sync_complete' });
    soundForEvent(client({ soundsEnabled: false }), { type: 'new_messages', alertCount: 3 });
    await new Promise((r) => setTimeout(r, 20));
    expect(play).not.toHaveBeenCalled();
  });
});

describe('soundForSent', () => {
  it('plays a quieter sound for a sent message', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    soundForSent(client({ notificationVolume: '50' }));
    await vi.waitFor(() => expect(play).toHaveBeenCalledWith('sent', 30));
  });

  it('is silent when sounds are off or the new-mail sound is none', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    soundForSent(client({ soundsEnabled: false }));
    soundForSent(client({ notificationSound: 'none' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(play).not.toHaveBeenCalled();
  });
});
