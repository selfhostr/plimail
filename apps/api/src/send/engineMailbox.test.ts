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

  it('keeps a raw 8-bit header that is not UTF-8 byte for byte', async () => {
    const engine = new FakeMailEngine();
    const headers = Buffer.from('Message-ID: <b@x>\r\nSubject: caf\xe9 cr\xe8me', 'latin1');
    const uid = engine.seed(A, 'INBOX', { messageId: 'b@x', headers });
    const ref = { accountId: A, folder: 'INBOX', uid, messageId: 'b@x' };
    const block = Buffer.from(await engineMailbox(engine).fetchHeaderBlock(ref));
    expect(block).toEqual(Buffer.concat([headers, Buffer.from('\r\n\r\n')]));
  });
});
