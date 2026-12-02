import { describe, expect, it, vi } from 'vitest';
import { downloadBody } from './download.ts';
import { fakeBodyClient } from './fakeBodyClient.testkit.ts';
import { classifyWarning, createParseWarningReporter, hashMessageId } from './parseWarnings.ts';

const ref = (uid: number, messageId: string | null = '<a@secret.example>') => ({
  accountId: 'acc',
  folder: 'INBOX',
  uid,
  messageId,
});

const CHARSET = ['part 1: charset "x" is unknown; read as windows-1252'];

function setup(opts: { perMinute?: number } = {}) {
  let t = 1_000_000;
  const warn = vi.fn();
  const r = createParseWarningReporter({
    log: { warn },
    ...(opts.perMinute ? { maxLogsPerMinute: opts.perMinute } : {}),
    now: () => t,
  });
  return { r, warn, advance: (ms: number) => (t += ms) };
}

describe('classifyWarning', () => {
  it('names the parser warnings by kind', () => {
    expect(classifyWarning('part 1: charset "x-foo" is unknown; read as windows-1252')).toBe(
      'unknown-charset',
    );
    expect(classifyWarning('part 2: body labelled base64 is not base64; showing it as received')).toBe(
      'base64-invalid',
    );
    expect(classifyWarning('part 1: multipart/mixed is missing its closing boundary')).toBe(
      'multipart-unclosed',
    );
    expect(
      classifyWarning('part 1: MIME nesting deeper than 20 levels; the parts below are not numbered'),
    ).toBe('nesting-too-deep');
    expect(classifyWarning('something new')).toBe('other');
  });
});

describe('parse warning reporter', () => {
  it('logs the account, folder, UID and a hashed Message-ID, never the warning text or the Message-ID', () => {
    const { r, warn } = setup();
    r.report(ref(7), ['attachment invoice-for-jane@example.com.pdf could not be located in the MIME tree']);
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields] = warn.mock.calls[0] ?? [];
    expect(fields).toMatchObject({
      accountId: 'acc',
      folder: 'INBOX',
      uid: 7,
      messageIdHash: hashMessageId('<a@secret.example>'),
      kinds: { 'attachment-unlocated': 1 },
    });
    const all = JSON.stringify(warn.mock.calls);
    expect(all).not.toContain('jane');
    expect(all).not.toContain('secret.example');
  });

  it('logs nothing for a clean parse', () => {
    const { r, warn } = setup();
    r.report(ref(1), []);
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs a mail once per process, however often it is parsed', () => {
    const { r, warn } = setup();
    for (let i = 0; i < 5; i++) r.report(ref(1), CHARSET);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(r.counts('acc')).toEqual({ 'unknown-charset': 1 });
  });

  it('caps the logs per minute, counts what it dropped and reports it on the next log', () => {
    const { r, warn, advance } = setup({ perMinute: 2 });
    for (let uid = 1; uid <= 5; uid++) r.report(ref(uid), CHARSET);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(r.suppressedTotal()).toBe(3);
    expect(r.counts('acc')).toEqual({ 'unknown-charset': 5 }); // counters still see every mail
    advance(60_000);
    r.report(ref(6), CHARSET);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[2]?.[0]).toMatchObject({ suppressedSinceLastLog: 3 });
  });

  it('counts per account', () => {
    const { r } = setup();
    r.report(ref(1), ['part 1: multipart/mixed is missing its closing boundary']);
    r.report({ ...ref(1), accountId: 'other' }, []);
    expect(r.counts('acc')).toEqual({ 'multipart-unclosed': 1 });
    expect(r.counts('other')).toEqual({});
  });
});

describe('downloadBody', () => {
  it('hands the Message-ID and the parser warnings to the caller', async () => {
    const node = { part: '1', type: 'text/html', parameters: { charset: 'utf-8' }, size: 9 };
    const { client } = fakeBodyClient(node, { '1': Buffer.from('<p>hi</p>') });
    (client as unknown as { fetchOne: () => Promise<unknown> }).fetchOne = async () => ({
      uid: 1,
      bodyStructure: node,
      envelope: { messageId: '<m@x>' },
    });
    const body = await downloadBody(client, 1);
    expect(body?.messageId).toBe('<m@x>');
    expect(body?.warnings).toEqual([]);
  });
});
