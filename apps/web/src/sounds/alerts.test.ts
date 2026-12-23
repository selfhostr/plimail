import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PREFS_KEY } from '../settings/prefs.ts';
import { answerSound } from './alerts.ts';
import * as sounds from './sounds.ts';
import { noteInteraction } from './useSound.ts';

const ask = (kind: unknown, prefs: object = {}) => {
  const q = new QueryClient();
  q.setQueryData(PREFS_KEY, prefs);
  const postMessage = vi.fn();
  answerSound(q, { data: { type: 'SOUND', kind }, ports: [{ postMessage } as unknown as MessagePort] });
  return postMessage.mock.calls[0]?.[0];
};
afterEach(() => vi.restoreAllMocks());

describe('the sound the service worker asks for', () => {
  it('is refused before the first interaction, then is the one of its kind at the chosen volume', () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    expect(ask('chat')).toBe(false);
    noteInteraction();
    expect(ask('chat', { notificationVolume: '40' })).toBe(true);
    expect(ask('calendar')).toBe(true);
    expect(play.mock.calls).toEqual([
      ['chat', 40],
      ['calendar', 70],
    ]);
  });

  it('is left to the system when the sounds are off, and for a kind it does not know', () => {
    const play = vi.spyOn(sounds, 'playSound').mockImplementation(() => {});
    noteInteraction();
    expect(ask('chat', { soundsEnabled: false })).toBe(false);
    expect(ask('chat', { notificationVolume: 0 })).toBe(false);
    expect(ask('mail')).toBe(false);
    expect(play).not.toHaveBeenCalled();
  });
});
