import { describe, expect, it } from 'vitest';
import { DeliveryError, SendError } from '../errors.ts';
import {
  afterFailure,
  classify,
  lateness,
  MAX_ATTEMPTS,
  nextTickDelay,
  pushFor,
  recoveryAction,
  ScheduledFailure,
} from './rules.ts';

const smtp = (f: object) =>
  Object.assign(new Error(String((f as { message?: string }).message ?? 'smtp')), f);
const before = { mailFromSent: false, bodyStarted: false };
const afterBody = { mailFromSent: true, bodyStarted: true };

describe('classify, send phase', () => {
  it.each([
    [
      { responseCode: 421, smtpStage: before },
      { outcome: 'retry', code: 'smtp_temporary' },
    ],
    [
      { responseCode: 451, smtpStage: afterBody },
      { outcome: 'retry', code: 'smtp_temporary' },
    ],
    [
      { responseCode: 535, code: 'EAUTH', smtpStage: before },
      { outcome: 'paused', pauseReason: 'needs_reauth' },
    ],
    [
      { responseCode: 552, smtpStage: afterBody },
      { outcome: 'failed', code: 'too_large' },
    ],
    [
      { responseCode: 554, response: '554 5.3.4 too big', smtpStage: afterBody },
      { outcome: 'failed', code: 'too_large' },
    ],
    [
      { responseCode: 550, smtpStage: afterBody },
      { outcome: 'failed', code: 'smtp_rejected' },
    ],
    [
      { code: 'ECONNECTION', smtpStage: afterBody },
      { outcome: 'uncertain', code: 'connection_lost' },
    ],
    [{ code: 'ECONNECTION' }, { outcome: 'uncertain', code: 'connection_lost' }],
    [
      { code: 'ETLS', smtpStage: before },
      { outcome: 'failed', code: 'tls' },
    ],
    [
      { code: 'EENVELOPE', message: 'no recipients', smtpStage: before },
      { outcome: 'failed', code: 'invalid_message' },
    ],
    [
      { code: 'EMESSAGE', message: 'message size exceeds', smtpStage: before },
      { outcome: 'failed', code: 'too_large' },
    ],
    [
      { code: 'ECONNECTION', smtpStage: { mailFromSent: true, bodyStarted: false } },
      { outcome: 'retry', code: 'connection_failed' },
    ],
  ])('%o', (err, expected) => {
    expect(classify(smtp(err), 'send')).toMatchObject(expected);
    // The same through the DeliveryError the pipeline throws.
    expect(classify(new DeliveryError(smtp(err)), 'send')).toMatchObject(expected);
  });

  it('fails a disabled SMTP AUTH for good, never as a reauth', () => {
    const err = smtp({
      responseCode: 535,
      code: 'EAUTH',
      response: '535 5.7.139 SmtpClientAuthentication is disabled',
    });
    expect(classify(err, 'send')).toEqual({ outcome: 'failed', code: 'smtp_auth_disabled' });
  });
});

describe('classify, prepare phase', () => {
  it('pauses for a sign-in, fails bad input and config, retries the rest', () => {
    expect(
      classify(Object.assign(new Error('x'), { accountErrorCode: 'oauth_reauth' }), 'prepare'),
    ).toMatchObject({
      outcome: 'paused',
      pauseReason: 'needs_reauth',
    });
    expect(classify(new SendError(400, 'bad'), 'prepare')).toEqual({
      outcome: 'failed',
      code: 'invalid_message',
    });
    expect(classify(new SendError(403, 'plain'), 'prepare')).toEqual({ outcome: 'failed', code: 'config' });
    expect(classify(new TypeError('x is not a function'), 'prepare')).toEqual({
      outcome: 'failed',
      code: 'invalid_message',
    });
    expect(classify(new TypeError('fetch failed'), 'prepare')).toEqual({
      outcome: 'retry',
      code: 'transient',
    });
    expect(classify(Object.assign(new Error('private'), { hostRefused: true }), 'prepare')).toEqual({
      outcome: 'failed',
      code: 'config',
    });
    expect(classify(new ScheduledFailure('alias_missing'), 'prepare')).toEqual({
      outcome: 'failed',
      code: 'alias_missing',
    });
    expect(classify(new Error('db timeout'), 'prepare')).toEqual({ outcome: 'retry', code: 'transient' });
  });
});

describe('afterFailure', () => {
  it('backs off 1 min, 5 min, 15 min, 1 h, 3 h, then gives up', () => {
    const retry = { outcome: 'retry' as const, code: 'smtp_temporary' };
    expect([1, 2, 3, 4, 5].map((n) => (afterFailure(retry, n) as { delayMs: number }).delayMs)).toEqual([
      60_000, 300_000, 900_000, 3_600_000, 10_800_000,
    ]);
    expect(afterFailure(retry, MAX_ATTEMPTS)).toEqual({
      outcome: 'failed',
      code: 'gave_up',
      lastCode: 'smtp_temporary',
    });
    expect(afterFailure({ outcome: 'uncertain', code: 'x' }, 1)).toEqual({ outcome: 'uncertain', code: 'x' });
  });
});

describe('recoveryAction', () => {
  it('finishes an accepted send, checks one handed to SMTP, reschedules the rest', () => {
    expect(recoveryAction({ smtp_accepted_at: new Date(), smtp_started_at: new Date() })).toBe(
      'finish_accepted',
    );
    expect(recoveryAction({ smtp_accepted_at: null, smtp_started_at: new Date() })).toBe('check_sent');
    expect(recoveryAction({ smtp_accepted_at: null, smtp_started_at: null })).toBe('reschedule');
  });
});

describe('lateness and ticks', () => {
  it('says why a message is late', () => {
    expect(lateness(60_000, false, false)).toEqual({ overdue: false, late: false, lateReason: null });
    expect(lateness(6 * 60_000, true, true).lateReason).toBe('retried');
    expect(lateness(6 * 60_000, false, true).lateReason).toBe('offline');
    expect(lateness(6 * 60_000, false, false).lateReason).toBe('delayed');
    expect(lateness(7 * 60 * 60_000, false, false).overdue).toBe(true);
  });
  it('ticks at the next due time, within 250 ms and 30 s', () => {
    expect(nextTickDelay(null, 0)).toBe(30_000);
    expect(nextTickDelay(100, 0)).toBe(250);
    expect(nextTickDelay(5_000, 0)).toBe(5_000);
    expect(nextTickDelay(60_000, 0)).toBe(30_000);
    expect(nextTickDelay(-1, 0)).toBe(30_000);
  });
});

describe('pushFor', () => {
  it('carries the subject, the reason and the link, nothing else of the message', () => {
    const p = pushFor({
      id: 'abc',
      status: 'paused',
      pauseReason: 'overdue',
      subject: 'Report',
      sendAt: new Date('2026-03-02T09:00:00Z'),
      timeZone: 'Europe/Zurich',
      offline: true,
    });
    expect(p).toMatchObject({ title: 'Report', url: '/?scheduled=abc', tag: 'scheduled-abc' });
    expect(p.body).toBe(
      'Not sent: was scheduled for Mon, Mar 2, 10:00 AM. Plimail was offline. Open to send or reschedule.',
    );
    expect(
      pushFor({
        id: 'x',
        status: 'failed',
        failureCode: 'nope',
        subject: null,
        sendAt: new Date(),
        timeZone: 'Bad/Zone',
      }),
    ).toMatchObject({
      title: 'Scheduled message',
      body: 'Not sent: It could not be sent.',
    });
  });
});
