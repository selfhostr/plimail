import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PREFS_KEY } from '../settings/prefs.ts';
import * as sounds from './sounds.ts';
import { soundForEvent } from './useSound.ts';

afterEach(() => vi.restoreAllMocks());

describe('soundForEvent', () => {
  const client = (prefs: object) => {
    const q = new QueryClient();
    q.setQueryData(PREFS_KEY, prefs);
    return q;
  };

  it('plays the chosen sound at the chosen volume when mail to alert about arrives', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    soundForEvent(client({ notificationSound: 'marimba', notificationVolume: '40' }), {
      type: 'new_messages',
      alertCount: 2,
    });
    await vi.waitFor(() => expect(play).toHaveBeenCalledWith('marimba', 40));
  });

  it('stays silent when nothing is worth an alert, for other events and when the sound is off', async () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    soundForEvent(client({}), { type: 'new_messages', alertCount: 0 });
    soundForEvent(client({}), { type: 'sync_complete' });
    expect(play).not.toHaveBeenCalled();
    soundForEvent(client({ notificationSound: 'none' }), { type: 'new_messages', alertCount: 1 });
    await vi.waitFor(() => expect(play).toHaveBeenCalledWith('none', 70));
  });
});
