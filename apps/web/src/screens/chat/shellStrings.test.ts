// The shell reads its chat texts from shellStrings.ts (the first load); the chat screens still reach them through
// `tc`, in every language, with no missing text.
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n/core.ts';
import { tcs } from './shellStrings.ts';
import { tc } from './strings.ts';

afterEach(() => setLanguage('fr'));

describe('chat shell strings', () => {
  it.each(['fr', 'en', 'de', 'it'] as const)('tc and tcs agree in %s', async (code) => {
    await setLanguage(code);
    expect(tc.app).toBe(tcs.app);
    expect(tc.rooms.title).toBe(tcs.rooms.title);
    expect(tc.unreadTotal(3)).toBe(tcs.unreadTotal(3));
    expect(tc.rooms.title).not.toBe('');
    // The rest of the chat's texts stay in the chat's own file.
    expect(tc.posts.newPost).toBeTruthy();
  });

  it('speaks the language asked, not French', async () => {
    await setLanguage('en');
    expect(tcs.rooms.title).toBe('Voice rooms');
    expect(tc.rooms.title).toBe('Voice rooms');
    await setLanguage('de');
    expect(tc.app).toBe('Chat');
    expect(tc.rooms.title).not.toBe('Salons vocaux');
  });
});
