import { createJmapApiKey, jmapLab, jmapLabEnabled, jmapLabUrl, resetJmapUser } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  discoverSession,
  guardedTransport,
  JmapAuthError,
  JmapClient,
  type JmapInvocation,
  JmapMethodError,
  JmapNotFoundError,
  JmapRequestError,
  type JmapTransport,
  primaryAccountId,
} from '../src/index.ts';

// Against Stalwart's JMAP (lab/compat/compose.yml), as j1, through the guarded transport: the lab is plain
// HTTP on 127.0.0.1, so the policy allows insecure and private hosts, and the session's https://mail.lab.test
// is moved onto the lab port (jmapLabUrl) before the transport sees it.
const USER = 'j1';
const guarded = guardedTransport({ policy: { allowInsecureTls: true, allowPrivateHosts: true } });
const transport: JmapTransport = (req) => guarded({ ...req, url: jmapLabUrl(req.url) });
const sessionUrl = `${jmapLab.origin}/jmap/session`;
const basic = (password: string = jmapLab.password) =>
  new JmapClient({ sessionUrl, auth: { type: 'basic', username: USER, password }, transport });

const RAW = Buffer.from(
  'From: Alice <alice@lab.test>\r\nTo: j1@lab.test\r\nSubject: =?ISO-8859-1?Q?caf=E9?=\r\n' +
    'Message-ID: <jmap-lab-1@lab.test>\r\nDate: Sat, 12 Dec 2026 10:00:00 +0000\r\n' +
    'Content-Type: text/plain; charset=ISO-8859-1\r\n\r\ncaf\xe9\r\n',
  'latin1',
);

describe.skipIf(!jmapLabEnabled())('JmapClient against Stalwart', () => {
  beforeAll(() => resetJmapUser(USER));
  afterAll(() => resetJmapUser(USER));

  it('discovers the session from the bare origin (.well-known/jmap redirect, no credentials sent)', async () => {
    expect(await discoverSession({ url: jmapLab.origin }, { transport })).toEqual({
      sessionUrl,
      source: 'url',
    });
  });

  it('authenticates with Basic and with a Bearer API key; refuses a wrong password', async () => {
    const session = await basic().session();
    const accountId = primaryAccountId(session);
    expect(primaryAccountId(session, 'urn:ietf:params:jmap:submission')).toBe(accountId);
    const bearer = new JmapClient({
      sessionUrl,
      auth: { type: 'bearer', token: await createJmapApiKey(USER) },
      transport,
    });
    const boxes = await bearer.call<{ list: Array<{ role: string | null }> }>('Mailbox/get', { accountId });
    expect(boxes.list.map((b) => b.role)).toContain('inbox');
    await expect(basic('wrong-password-for-j1').session()).rejects.toBeInstanceOf(JmapAuthError);
  });

  it('uploads a message, imports it, and downloads the same bytes', async () => {
    const c = basic();
    const accountId = primaryAccountId(await c.session());
    const up = await c.upload(accountId, RAW, 'message/rfc822');
    expect(up.size).toBe(RAW.byteLength);
    const boxes = await c.call<{ list: Array<{ id: string; role: string | null }> }>('Mailbox/get', {
      accountId,
    });
    const inbox = boxes.list.find((b) => b.role === 'inbox')?.id as string;
    const imported = await c.call<{ created: Record<string, { id: string; blobId: string }> }>(
      'Email/import',
      {
        accountId,
        emails: { e: { blobId: up.blobId, mailboxIds: { [inbox]: true }, keywords: { $seen: true } } },
      },
    );
    const email = imported.created.e as { id: string; blobId: string };
    const got = await c.call<{ list: Array<{ subject: string; messageId: string[] }> }>('Email/get', {
      accountId,
      ids: [email.id],
      properties: ['subject', 'messageId'],
    });
    expect(got.list[0]).toMatchObject({ subject: 'café', messageId: ['jmap-lab-1@lab.test'] });
    expect([
      ...(await c.download(accountId, email.blobId, { type: 'message/rfc822', name: 'm.eml' })),
    ]).toEqual([...RAW]);
    await expect(c.download(accountId, 'no-such-blob')).rejects.toBeInstanceOf(JmapNotFoundError);
  });

  it('types the errors: an unknown method, and request-level errors from the server', async () => {
    const c = basic();
    const session = await c.session();
    const accountId = primaryAccountId(session);
    await expect(c.call('Nope/get', { accountId })).rejects.toMatchObject({ type: 'unknownMethod' });
    await expect(c.call('Nope/get', { accountId })).rejects.toBeInstanceOf(JmapMethodError);
    // Pretend the session allows more than it does, so the request reaches Stalwart and Stalwart refuses it.
    session.capabilities['urn:plimail:not-a-capability'] = {};
    const unknown = await c
      .call('Mailbox/get', { accountId }, ['urn:ietf:params:jmap:core', 'urn:plimail:not-a-capability'])
      .catch((e) => e);
    expect(unknown).toBeInstanceOf(JmapRequestError);
    expect(unknown.type).toBe('unknownCapability');
    const max = session.core.maxCallsInRequest;
    session.core.maxCallsInRequest = max + 10;
    const calls: JmapInvocation[] = Array.from({ length: max + 1 }, (_, i) => [
      'Mailbox/get',
      { accountId },
      `c${i}`,
    ]);
    const limit = await c.request(calls).catch((e) => e);
    expect(limit).toBeInstanceOf(JmapRequestError);
    expect(limit).toMatchObject({ type: 'limit', limit: 'maxCallsInRequest' });
  });
});
