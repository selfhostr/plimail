import { expect, it } from 'vitest';
import { engineInvitePartReader } from './inviteParts.ts';

it('asks the engine for the part ids and maps the answer by part id', async () => {
  const asked: unknown[] = [];
  const reader = engineInvitePartReader({
    async fetchParts(ref, ids) {
      asked.push(ref, ids);
      return [{ partId: '1.2', contentType: 'text/calendar', filename: null, data: new Uint8Array([1]) }];
    },
  });
  const ref = { accountId: 'a', folder: 'INBOX', uid: 3, messageId: '<m@x>' };
  const out = await reader.fetchParts(ref, [
    { part: '1.2', encoding: 'base64' },
    { part: '1.3', encoding: '7bit' },
  ]);
  expect(asked).toEqual([ref, ['1.2', '1.3']]);
  expect([...out.keys()]).toEqual(['1.2']);
});
