// Address verification without typing the code: the code goes to the account's own address, and Plimail
// already reads that mailbox, so it looks for the mail itself (by the Message-ID it sent it under), reads the
// code, completes the proof, and deletes that one mail. It starts by itself when an account is added. Anything
// that goes wrong leaves the pending code in place: the user types it (specs/api/accounts.md#address-verification).
import { randomBytes } from 'node:crypto';
import type { MessageRef } from '@plimail/contract';
import { parseMessage } from '@plimail/mime';
import { SmtpDisabledError } from '@plimail/smtp';
import { SystemEmailNotConfigured } from '../auth/mailer.ts';
import { addressProved } from '../calendar/shareHolders.ts';
import type { AppDeps } from '../env.ts';
import { MailOps } from '../mail/engine.ts';
import { adjustCounts, mappingsOf, rolePaths } from '../mail/store.ts';
import { languageOf } from '../systemMail/language.ts';
import { verificationCodeIn, verificationMail } from '../systemMail/mails.ts';
import {
  CODE_TTL_MS,
  codeHash,
  MAX_ATTEMPTS,
  newCode,
  normalizeAddress,
  provesAddress,
  SEND_LIMITS,
  sameHash,
  sendLimitHit,
  verificationKey,
} from './addressVerification.ts';
import type { AccountRow, AddressVerificationRow } from './store.ts';

/** A Message-ID no other mail can carry: 128 random bits. Without angle brackets. */
export const newVerificationMessageId = (): string =>
  `plimail-verify-${randomBytes(16).toString('hex')}@verify.invalid`;

/** The search asks for mail received since the day before yesterday: a server may be off by a time zone. */
const SEARCH_MARGIN_MS = 48 * 60 * 60_000;
/** Junk folders looked in, the special-use one first. */
const MAX_JUNK_FOLDERS = 2;
/** Mails of earlier sends still looked for after a new one: any of them proves the address, all are deleted. */
const MAX_SENDS = 4;
const MAX_REMOVALS = 3;
const ROW_AGAIN_MS = 5_000;
/** An account that is not connected this long after it was added gets no code by itself. */
const CONNECT_WAIT_MS = 2 * 60_000;
const CONNECT_POLL_MS = 500;
const CONNECT_GRACE_MS = 5_000;

/**
 * `checking`: Plimail is at it by itself, nothing to do. `code`: a code was sent and Plimail has not found it,
 * it can be typed. Null: neither.
 */
export type VerificationState = 'checking' | 'code' | null;

export type SendOutcome =
  | { ok: true; expiresAt: Date; read: Promise<boolean> }
  | {
      ok: false;
      reason:
        | 'invalid_address'
        | 'already_verified'
        | 'system_email_unavailable'
        | 'verification_send_failed';
    }
  | { ok: false; reason: 'verification_rate_limited'; retryMs: number };

type Send = {
  messageId: string;
  address: string;
  accountEmail: string;
  hash: string;
  sentAt: number;
  expiresAt: number;
  /** Nothing left to do with this mail: deleted, not ours, or out of time. */
  settled: boolean;
  removals: number;
};

type Reading = { sends: Send[]; checking: boolean; verified: boolean; looks: number; lastError: unknown };

export class AddressVerifier {
  private readonly deps: AppDeps;
  /** Added accounts whose code is about to go out, once they are connected. */
  private readonly waiting = new Set<string>();
  /** The reading under way, per account. A new send takes over from the previous one. */
  private readonly readings = new Map<string, Reading>();

  constructor(deps: AppDeps) {
    this.deps = deps;
  }

  private get acc() {
    return this.deps.mailAccounts;
  }

  private get key() {
    return verificationKey(this.acc.encryptionKey);
  }

  /** Whether Plimail can read the mail back and delete it: a JMAP account is read-only. */
  private readable(account: AccountRow): boolean {
    return (
      this.acc.autoVerify.delaysMs.length > 0 && account.protocol === 'imap' && account.enabled !== false
    );
  }

  state(account: AccountRow, row: AddressVerificationRow | undefined, now = Date.now()): VerificationState {
    if (provesAddress(row, account.email_address, now)) return null;
    if (this.readings.get(account.id)?.checking) return 'checking';
    if (this.waiting.has(account.id) && !this.deps.engine.health(account.id).lastError) return 'checking';
    const pending =
      !!row?.code_hash &&
      row.account_email === account.email_address &&
      row.attempts < MAX_ATTEMPTS &&
      (row.code_expires_at?.getTime() ?? 0) > now;
    return pending ? 'code' : null;
  }

  /** Makes the open pages read the accounts again. Never `account_connected`: that one takes a shown error away. */
  private changed(account: Pick<AccountRow, 'id' | 'user_id'>): void {
    this.deps.hub.send(account.user_id, { type: 'accounts_changed', kind: 'mail' });
  }

  private track<T>(run: Promise<T>): Promise<T> {
    this.acc.autoVerify.track?.(run);
    return run;
  }

  // ── Sending ──

  /**
   * Sends a code, within the limits, and starts reading it back. `client`: the key of the per-address limit;
   * `accept`: the languages of the browser that asks (systemMail/language.ts).
   */
  async send(account: AccountRow, client: string, accept?: string): Promise<SendOutcome> {
    const { store, rateLimiter } = this.acc;
    const address = normalizeAddress(account.email_address);
    if (!address) return { ok: false, reason: 'invalid_address' };
    const [previous] = await store.addressVerifications([account.id]);
    if (provesAddress(previous, account.email_address)) return { ok: false, reason: 'already_verified' };
    // The send is counted first, then the limits read with it: parallel sends see each other. The log is
    // per user and per address, so removing and adding the account again starts no new budget.
    const now = new Date();
    const reserved = await store.reserveVerificationSend(account.user_id, address, now);
    const counted = sendLimitHit(await store.verificationSendCounts(account.user_id, address, now));
    // Per client address last, in memory, so a send refused above does not use that budget.
    const byIp = counted
      ? null
      : rateLimiter.consume(`verification-send-ip:${client}`, SEND_LIMITS.ipHour, 3_600_000);
    const hit = counted ?? (byIp?.limited ? { windowMs: byIp.resetMs } : null);
    if (hit) {
      await store.releaseVerificationSend(reserved);
      return { ok: false, reason: 'verification_rate_limited', retryMs: hit.windowMs };
    }
    try {
      return { ok: true, ...(await this.deliver(account, address, accept)) };
    } catch (err) {
      if (err instanceof SystemEmailNotConfigured || err instanceof SmtpDisabledError) {
        await store.releaseVerificationSend(reserved);
        return { ok: false, reason: 'system_email_unavailable' };
      }
      this.deps.log.warn({ err, accountId: account.id }, 'address verification code not sent');
      return { ok: false, reason: 'verification_send_failed' };
    }
  }

  /**
   * Sends a code through the system email and starts reading it back, no limit checked. `read` resolves true once
   * the address is verified, false when the code did not show up in time (it is still looked for, less often).
   */
  async deliver(
    account: AccountRow,
    address: string,
    accept?: string,
  ): Promise<{ expiresAt: Date; read: Promise<boolean> }> {
    const now = Date.now();
    const code = newCode();
    const messageId = newVerificationMessageId();
    // The address that will be proven, not the text it was read from.
    const to = address;
    const lang = await languageOf(this.deps.db, account.user_id, accept);
    const mail = verificationMail(lang, to, code, CODE_TTL_MS / 60_000);
    this.acc.verificationMails.expect(account.id, mail.subject);
    await this.deps.auth.mailer.send({ to, messageId, ...mail });
    const expiresAt = new Date(now + CODE_TTL_MS);
    const hash = codeHash(this.key, account.id, address, code);
    await this.acc.store.saveSentCode({
      account_id: account.id,
      user_id: account.user_id,
      address,
      account_email: account.email_address,
      verified_at: null,
      code_hash: hash,
      code_expires_at: expiresAt,
      attempts: 0,
    });
    const read = this.read(account, {
      messageId,
      address,
      accountEmail: account.email_address,
      hash,
      sentAt: now,
      expiresAt: expiresAt.getTime(),
      settled: false,
      removals: 0,
    });
    return { expiresAt, read };
  }

  /**
   * An account was just added, or its login just changed: once it is connected, sends the code and reads it back,
   * all in the background. Only when no code was ever sent for it, and only with a system email. Never throws.
   */
  startInBackground(account: AccountRow, client: string, accept?: string): void {
    if (!this.readable(account) || this.waiting.has(account.id)) return;
    // At once, so the page that added the account reads `checking`; its next events correct it if nothing is sent.
    this.waiting.add(account.id);
    void this.track(
      this.firstCode(account, client, accept)
        .catch((err: unknown) =>
          this.deps.log.warn({ err, accountId: account.id }, 'address verification not started'),
        )
        .finally(() => this.waiting.delete(account.id)),
    );
  }

  private async firstCode(account: AccountRow, client: string, accept?: string): Promise<void> {
    const { store } = this.acc;
    const [row] = await store.addressVerifications([account.id]);
    if (row || !normalizeAddress(account.email_address)) return;
    if ((await this.deps.auth.mailer.configured?.()) === false) return;
    // A login the server refuses gets no mail: nothing could read it, and the address may be anybody's.
    if (!(await this.connected(account.id))) return;
    const fresh = await store.find(account.user_id, account.id);
    if (!fresh || !this.readable(fresh)) return;
    const sent = await this.send(fresh, client, accept);
    if (sent.ok) return;
    this.deps.log.info({ accountId: account.id, reason: sent.reason }, 'no address code on adding');
    this.waiting.delete(account.id);
    this.changed(account);
  }

  private async connected(accountId: string): Promise<boolean> {
    for (let waited = 0; waited < CONNECT_WAIT_MS; waited += CONNECT_POLL_MS) {
      const h = this.deps.engine.health(accountId);
      if (h.connected) return true;
      // Right after a corrected password the error shown is still the one of the old password.
      if (h.lastError && waited >= CONNECT_GRACE_MS) return false;
      await this.acc.autoVerify.sleep(CONNECT_POLL_MS);
    }
    return false;
  }

  /** The provider's sign-in proved the address (oauth/signin.ts, `addressProven`): no mail to send. */
  async markProven(account: AccountRow): Promise<void> {
    const address = normalizeAddress(account.email_address);
    if (!address) return;
    const now = new Date();
    // A code nobody was sent, consumed at once: the same conditional writes as a typed one.
    const hash = randomBytes(32).toString('hex');
    await this.acc.store.saveSentCode({
      account_id: account.id,
      user_id: account.user_id,
      address,
      account_email: account.email_address,
      verified_at: null,
      code_hash: hash,
      code_expires_at: new Date(now.getTime() + CODE_TTL_MS),
      attempts: 0,
    });
    if (!(await this.acc.store.markAddressVerified(account.id, hash, now))) return;
    await this.bindShares(account.id, address);
    this.deps.log.info({ accountId: account.id }, 'address verified by the provider sign-in');
    this.changed(account);
  }

  /** Calendar shares made to this address while nobody proved it are this user's now (pending). */
  private async bindShares(accountId: string, address: string): Promise<void> {
    await addressProved(this.deps, accountId, address).catch((err: unknown) =>
      this.deps.log.warn({ err, accountId }, 'calendar shares not bound after an address proof'),
    );
  }

  // ── Reading back ──

  private read(account: AccountRow, send: Send): Promise<boolean> {
    if (!this.readable(account)) return Promise.resolve(false);
    const before = this.readings.get(account.id)?.sends.filter((s) => !s.settled) ?? [];
    const reading: Reading = {
      sends: [send, ...before].slice(0, MAX_SENDS),
      checking: true,
      verified: false,
      looks: 0,
      lastError: undefined,
    };
    this.readings.set(account.id, reading);
    this.changed(account);
    // Not awaited: on an account that is not connected yet it lasts as long as the first sync.
    this.deps.engine.start(account.id).catch((err: unknown) => {
      reading.lastError = err;
    });
    return this.track(this.firstLooks(account, reading));
  }

  private async firstLooks(account: AccountRow, reading: Reading): Promise<boolean> {
    await this.looks(account, reading, this.acc.autoVerify.delaysMs, () => reading.verified);
    if (this.readings.get(account.id) !== reading) return reading.verified;
    reading.checking = false;
    if (!reading.verified) {
      if (reading.sends.some((s) => !s.settled))
        this.deps.log.warn(
          { err: reading.lastError, accountId: account.id, looks: reading.looks },
          'address auto-verification: the mail is not there yet, the code can be typed',
        );
      this.changed(account);
    }
    // A mail that comes later (greylisting) still verifies by itself; one that comes after the address was
    // proven another way is still deleted.
    void this.track(
      this.looks(account, reading, this.acc.autoVerify.lateDelaysMs, () => false).finally(() => {
        if (this.readings.get(account.id) === reading) this.readings.delete(account.id);
      }),
    );
    return reading.verified;
  }

  /** Looks after each delay, until `done`, every mail is settled, or a newer send took over. Never throws. */
  private async looks(
    account: AccountRow,
    reading: Reading,
    delaysMs: readonly number[],
    done: () => boolean,
  ): Promise<void> {
    for (const ms of delaysMs) {
      if (done() || reading.sends.every((s) => s.settled)) return;
      await this.acc.autoVerify.sleep(ms);
      if (this.readings.get(account.id) !== reading) return;
      reading.looks++;
      try {
        const current = await this.acc.store.find(account.user_id, account.id);
        if (!current || !this.readable(current)) {
          for (const s of reading.sends) s.settled = true;
          return;
        }
        await this.look(current, reading);
      } catch (err) {
        reading.lastError = err;
      }
    }
  }

  private async look(account: AccountRow, reading: Reading): Promise<void> {
    const junk = await rolePaths(this.deps.db, account.id, mappingsOf(account.folder_mappings), 'spam').catch(
      () => new Set<string>(),
    );
    junk.delete('INBOX');
    const folders = ['INBOX', ...[...junk].slice(0, MAX_JUNK_FOLDERS)];
    for (const send of reading.sends) {
      if (send.settled) continue;
      if (send.expiresAt <= Date.now()) {
        send.settled = true;
        continue;
      }
      for (const folder of folders) {
        try {
          const uid = await this.deps.engine.findUidByMessageId(account.id, folder, send.messageId, {
            since: new Date(send.sentAt - SEARCH_MARGIN_MS),
          });
          if (uid === null) continue;
          await this.found(account, reading, send, {
            accountId: account.id,
            folder,
            uid,
            messageId: send.messageId,
          });
          break;
        } catch (err) {
          reading.lastError = err;
        }
      }
    }
  }

  /** The mail with our Message-ID: ours only if the code in it is the one sent under that Message-ID. */
  private async found(account: AccountRow, reading: Reading, send: Send, ref: MessageRef): Promise<void> {
    const { store } = this.acc;
    const { engine, log } = this.deps;
    const parsed = await parseMessage(await engine.fetchRaw(ref));
    const code = verificationCodeIn(parsed.text);
    if (!code || !sameHash(codeHash(this.key, account.id, send.address, code), send.hash)) {
      send.settled = true;
      log.warn({ accountId: account.id }, 'address auto-verification: the mail found carries another code');
      return;
    }
    if (!reading.verified && account.email_address === send.accountEmail) {
      // The mail of an earlier send proves the same address: sending again does not lose it.
      const pending = reading.sends[0]?.hash ?? send.hash;
      if (await store.markAddressVerified(account.id, pending, new Date())) {
        reading.verified = true;
        log.info(
          {
            accountId: account.id,
            ms: Date.now() - send.sentAt,
            looks: reading.looks,
            folder: ref.folder === 'INBOX' ? 'inbox' : 'junk',
          },
          'address verified from its own mailbox',
        );
        await this.bindShares(account.id, send.address);
        this.changed(account);
      } else {
        // Typed by the user meanwhile, or given up after too many wrong codes: only the mail is left.
        const [row] = await store.addressVerifications([account.id]);
        reading.verified = provesAddress(row, account.email_address);
      }
    }
    // Only this message: the engine checks its UIDVALIDITY and Message-ID before it expunges that one UID.
    const report = await new MailOps(engine, log).remove([ref]);
    send.removals++;
    if (report.deleted.length === 1) {
      send.settled = true;
      await this.dropRow(account, ref);
      // A batch of the first sync read before the expunge may still write it.
      void this.track(this.acc.autoVerify.sleep(ROW_AGAIN_MS).then(() => this.dropRow(account, ref)));
    } else if (send.removals >= MAX_REMOVALS) {
      send.settled = true;
      log.warn({ accountId: account.id }, 'the address verification mail was not deleted');
    }
  }

  /** The row of the deleted mail: during a first sync nothing else takes it out of the list for minutes. */
  private async dropRow(account: AccountRow, ref: MessageRef): Promise<void> {
    try {
      const rows = await this.deps.db
        .deleteFrom('messages')
        .where('account_id', '=', ref.accountId)
        .where('folder', '=', ref.folder)
        .where('uid', '=', String(ref.uid))
        .where('message_id', 'in', [ref.messageId as string, `<${ref.messageId}>`])
        .returning('is_read')
        .execute();
      const [row] = rows;
      if (!row) return;
      await adjustCounts(this.deps.db, ref.accountId, ref.folder, -1, row.is_read ? 0 : -1);
      this.deps.hub.send(account.user_id, {
        type: 'folder_updated',
        accountId: ref.accountId,
        folder: ref.folder,
      });
    } catch (err) {
      this.deps.log.warn(
        { err, accountId: account.id },
        'the row of the verification mail stays until the next sync',
      );
    }
  }
}

const verifiers = new WeakMap<AppDeps['mailAccounts'], AddressVerifier>();

/** The one verifier of the server: the account, sign-in and admin routes share what it is doing. */
export function addressVerifier(deps: AppDeps): AddressVerifier {
  let v = verifiers.get(deps.mailAccounts);
  if (!v) {
    v = new AddressVerifier(deps);
    verifiers.set(deps.mailAccounts, v);
  }
  return v;
}
