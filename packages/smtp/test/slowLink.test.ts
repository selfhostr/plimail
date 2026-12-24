import { bigAttachmentMessage, lab, toxiproxy } from '@plimail/lab';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sendWithRetry, sessionMs } from '../src/transport.ts';
import { bySubject, smtpOptions, uniqueSubject } from './helpers.ts';

// The end of a whole SMTP session (transport.ts) is for a server that never finishes, not for a thin line: a mail that
// takes longer than the idle timeout to go up must still go out.
let proxy: toxiproxy.LabProxy;
beforeAll(async () => {
  proxy = await toxiproxy.createProxy('smtp', 'mailpit:1025');
});
afterAll(() => proxy?.remove());

it('sends a mail that needs over a minute on a line of 60 KB/s', async () => {
  const subject = uniqueSubject('slow line');
  const raw = bigAttachmentMessage(3.5 * 1024 * 1024)
    .toString('latin1')
    .replace('Subject: Five megabyte attachment', `Subject: ${subject}`);
  const mail = { raw, envelope: { from: 'u1@lab.test', to: ['u2@lab.test'] } };
  await proxy.bandwidth(60);
  const started = Date.now();
  await sendWithRetry(mail, {
    addresses: [],
    host: lab.host,
    options: { ...smtpOptions, port: proxy.port },
  });
  const took = Date.now() - started;
  expect(took).toBeGreaterThan(61_000);
  expect(took).toBeLessThan(sessionMs(mail));
  expect(await bySubject(subject)).toHaveLength(1);
}, 240_000);
