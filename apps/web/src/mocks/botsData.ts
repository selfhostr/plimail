// What the chat mock and the bots mock share about bots (specs/api/chat-bots.md): the fixed ids, and whether the
// bots are part of the fixture at all. They are not unless asked, so the screens that count conversations are left
// as they were: `localStorage['plimail.mock.bots']` = `1` in the browser, `globalThis.__mockWithBots` in a test.
import * as fx from './fixtures.ts';

export const BOT_CHANNEL_ID = fx.id(7110);
export const DJ_ID = fx.id(7401);
export const QUIZ_ID = fx.id(7402);

export const botsOn = (): boolean => {
  const g = globalThis as { __mockWithBots?: boolean };
  if (g.__mockWithBots) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.bots') === '1';
  } catch {
    return false;
  }
};
