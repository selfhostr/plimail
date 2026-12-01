import { describe, expect, it } from 'vitest';
import { FakeMailEngine } from '../fakeEngine.ts';
import { engineMailbox } from './engineMailbox.ts';
import { headerMap } from './special.ts';

const A = '11111111-1111-4111-8111-111111111111';

describe('engineMailbox', () => {
  it('gives back the header bytes the server holds, UTF-8 included', async () => {
    const engine = new FakeMailEngine();
    const headers = 'Message-ID: <a@x>\r\nDisposition-Notification-To: Zoë Łukasz <z@x>';
    const uid = engine.seed(A, 'INBOX', { messageId: 'a@x', headers });
    const block = await engineMailbox(engine).fetchHeaderBlock({
      accountId: A,
      folder: 'INBOX',
      uid,
      messageId: 'a@x',
    });
    expect(Buffer.from(block).subarray(0, Buffer.byteLength(headers))).toEqual(Buffer.from(headers, 'utf8'));
    // Read like a raw message: the same bytes headerMap would see in fetchRaw's answer.
    const raw = Buffer.from(`${headers}\r\n\r\nbody`, 'utf8');
    expect(headerMap(block)).toEqual(headerMap(raw));
  });
});
