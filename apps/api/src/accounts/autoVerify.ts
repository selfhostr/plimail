// Address verification without typing the code: the code goes to the account's own address, and Plimail
// already reads that mailbox, so it looks for the mail itself (by the Message-ID it sent it under), reads the
// code, completes the proof, and deletes that one mail. Anything that goes wrong leaves the pending code in
// place: the user types it, as before (specs/api/accounts.md#address-verification).
import { randomBytes } from 'node:crypto';
import type { MailEngine, MessageRef } from '@plimail/contract';
import type { Logger } from '@plimail/core';
import { parseMessage } from '@plimail/mime';
import { MailOps } from '../mail/engine.ts';
import { cleanCode, codeHash, sameHash, verificationKey } from './addressVerification.ts';
import type { AccountsDeps } from './deps.ts';
import type { AccountRow } from './store.ts';

/** A Message-ID no other mail can carry: 128 random bits. Without angle brackets. */
export const newVerificationMessageId = (): string =>
  `plimail-verify-${randomBytes(16).toString('hex')}@verify.invalid`;

const CODE_LINE = /^Code: (\d{8})\s*$/m;

export type AutoVerifyInput = {
  account: AccountRow;
  /** The normalized address. */
  address: string;
  /** The hash stored with the pending code: the proof is marked only while it is still the pending one. */
  pendingHash: string;
  messageId: string;
};

export type AutoVerifyEnv = {
  engine: MailEngine;
  deps: AccountsDeps;
  log: Logger;
  /** After a proof: calendar shares made to this address bind to the user. */
  onVerified: (address: string) => Promise<void>;
};

/**
 * Looks for the verification mail in the INBOX, a few times. When found and the code in it is the pending one,
 * marks the address verified and then deletes that mail (only it: the engine checks its Message-ID). Resolves
 * true when the address is verified, false otherwise (a warning is logged); never throws.
 */
export async function autoVerify(env: AutoVerifyEnv, input: AutoVerifyInput): Promise<boolean> {
  const { account, address, pendingHash, messageId } = input;
  const { attempts, pollMs, sleep } = env.deps.autoVerify;
  const warn = (reason: string, err?: unknown) =>
    env.log.warn(
      { err, accountId: account.id, reason },
      'address auto-verification failed, code stays manual',
    );
  if (attempts <= 0) return false;
  if (account.protocol !== 'imap' || account.enabled === false) {
    warn('account not on IMAP or disabled');
    return false;
  }
  const key = verificationKey(env.deps.encryptionKey);
  try {
    await env.engine.start(account.id);
  } catch (err) {
    warn('connection failed', err);
    return false;
  }
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(pollMs);
    let uid: number | null;
    try {
      uid = await env.engine.findUidByMessageId(account.id, 'INBOX', messageId);
    } catch (err) {
      lastError = err;
      continue;
    }
    if (uid === null) continue;
    const ref: MessageRef = { accountId: account.id, folder: 'INBOX', uid, messageId };
    let code: string | undefined;
    try {
      const parsed = await parseMessage(await env.engine.fetchRaw(ref));
      code = CODE_LINE.exec(parsed.text ?? '')?.[1];
    } catch (err) {
      lastError = err;
      continue;
    }
    if (!code || !sameHash(codeHash(key, account.id, address, cleanCode(code)), pendingHash)) {
      warn('the mail found does not carry the pending code');
      return false;
    }
    if (!(await env.deps.store.markAddressVerified(account.id, pendingHash, new Date()))) {
      warn('the pending code changed meanwhile');
      return false;
    }
    await env.onVerified(address).catch((err: unknown) => {
      env.log.warn({ err, accountId: account.id }, 'calendar shares not bound after an address proof');
    });
    // Only this message: MailOps hands the engine a ref with its Message-ID, which it checks before expunging.
    const report = await new MailOps(env.engine, env.log).remove([ref]);
    if (report.deleted.length !== 1) {
      env.log.warn({ accountId: account.id }, 'address verified, but the verification mail was not deleted');
    }
    return true;
  }
  warn('the verification mail did not arrive in time', lastError);
  return false;
}
