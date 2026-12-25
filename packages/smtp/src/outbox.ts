import { type DeliverDeps, type Delivery, deliverAndRecord, type SendResult } from './deliver.ts';
import { DeliveryError, mayHaveBeenDelivered, SendError } from './errors.ts';
import { SMTP_DISABLED_CODE } from './guard.ts';
import {
  HELD_LOST_AFTER_MS,
  type HeldAnswer,
  HeldSends,
  holdMs,
  IdempotencyCache,
  type IdempotencyKeys,
  type IdempotencyValue,
  isMaybeSentMark,
  MAYBE_SENT_MARK,
  type StoredHeldAnswer,
} from './held.ts';
import { missingSendFields, type SendInput, validateSendInput } from './input.ts';
import { type DraftPointer, type Log, silentLog } from './ports.ts';

// `POST /api/mail/send` without the HTTP: idempotency, the undo hold and the answers of
// specs/api/mail-send.md (mailSend.send). apps/api passes the body, the header and `prepare`, which
// resolves the identity, the forwarded content and the transport and builds the message (errors as
// SendError, answered as they are).

export type SendAnswer =
  | { status: 200; body: SendResult | HeldAnswer }
  | { status: 202; body: HeldAnswer }
  /** `saysWhy`: the words are the mail server's verdict or a known reason (DeliveryError). */
  | { status: number; body: { error: string; code?: string }; saysWhy?: true };

export type Prepare = (input: SendInput) => Promise<Delivery>;

const ALREADY_SENDING = 'This message is already being sent.';
const MAYBE_SENT = 'This message may already have been sent. Check the Sent folder before sending it again.';
const CHECK_SENT = 'check_sent';

/**
 * A held send whose SMTP attempt may have delivered it (see mayHaveBeenDelivered): its status reads
 * `failed` with `check_sent`, and its key keeps the "may have been sent" mark.
 */
export class MaybeSentError extends Error {
  readonly publicMessage = MAYBE_SENT;
  readonly publicCode = CHECK_SENT;
  constructor(cause: unknown) {
    super('send may have been delivered: the connection ended after DATA without a reply', { cause });
    this.name = 'MaybeSentError';
  }
}

/** Waits between the attempts at the `started` mark of a held send (three attempts in all). */
const MARK_RETRY_DELAYS_MS = [100, 400];

/** A held send that did not start because its `started` mark could not be stored: nothing was sent. */
export class HeldStartError extends Error {
  readonly publicMessage = 'Failed to send message. Please try again.';
  constructor() {
    super('held send not started: its idempotency mark could not be stored');
    this.name = 'HeldStartError';
  }
}

export class Outbox {
  readonly held: HeldSends;
  readonly idempotency: IdempotencyKeys;
  private readonly deps: DeliverDeps;
  private readonly now: () => number;
  private readonly log: Log;

  constructor(
    deps: DeliverDeps,
    options: { held?: HeldSends; idempotency?: IdempotencyKeys; now?: () => number } = {},
  ) {
    this.deps = deps;
    this.now = options.now ?? Date.now;
    this.log = deps.log ?? silentLog;
    this.held = options.held ?? new HeldSends({ now: this.now, ...(deps.log ? { log: deps.log } : {}) });
    this.idempotency = options.idempotency ?? new IdempotencyCache(this.now);
  }

  /** Writes the `started` mark of a held send, retried briefly; false when it could not be written. */
  private async markStarted(userId: string, key: string | null, value: StoredHeldAnswer): Promise<boolean> {
    if (!key) return true;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.idempotency.store(userId, key, value);
        return true;
      } catch (err) {
        if (attempt >= MARK_RETRY_DELAYS_MS.length) {
          this.log.error({ err }, 'held send started mark failed: not sending it');
          return false;
        }
        this.log.warn({ err, attempt }, 'held send started mark failed: retrying');
        await new Promise((r) => setTimeout(r, MARK_RETRY_DELAYS_MS[attempt]));
      }
    }
  }

  private remaining(sendAt: string): number {
    return Math.max(0, Date.parse(sendAt) - this.now());
  }

  /** `settled` is called once, when nothing of this send is in memory any more: refused, sent, failed or undone. */
  async send(
    userId: string,
    body: unknown,
    idempotencyHeader: unknown,
    prepare: Prepare,
    settled: () => void = () => {},
  ): Promise<SendAnswer> {
    let kept = false;
    try {
      return await this.sendOrHold(userId, body, idempotencyHeader, prepare, () => {
        kept = true;
        return settled;
      });
    } finally {
      if (!kept) settled();
    }
  }

  private replayHeld(answer: HeldAnswer): SendAnswer {
    return { status: 200, body: { ...answer, remainingMs: this.remaining(answer.sendAt) } };
  }

  /** The answer a key already settles; null when it holds none, or a held send that never started here. */
  private known(userId: string, cached: IdempotencyValue | null): SendAnswer | null {
    if (!cached) return null;
    if (cached === 'inflight') return { status: 409, body: { error: ALREADY_SENDING } };
    // An earlier attempt may have delivered it: never again without the user, who checks Sent.
    if (isMaybeSentMark(cached)) return { status: 409, body: { error: MAYBE_SENT, code: CHECK_SENT } };
    if (!('pending' in cached)) return { status: 200, body: cached };
    const { started, ...answer } = cached as StoredHeldAnswer;
    // The job is here (pending, sending, or just finished): replay it.
    if (this.held.status(userId, answer.pendingId).status !== 'unknown') return this.replayHeld(answer);
    // Not here: another process holds it, or held it and stopped. Once it started delivering, it may
    // have gone out: never send again, the client checks Sent.
    return started ? { status: 409, body: { error: MAYBE_SENT, code: CHECK_SENT } } : null;
  }

  /**
   * What a retry gets when its files are no longer there: a sent message frees its uploads, after its answer is kept.
   * Null when the key settles nothing.
   */
  async replay(userId: string, idempotencyHeader: unknown): Promise<SendAnswer | null> {
    const key = IdempotencyCache.key(idempotencyHeader);
    return key ? this.known(userId, await this.idempotency.get(userId, key)) : null;
  }

  /** `keep` is called when the job is held: what it returns is then called at the end of the job. */
  private async sendOrHold(
    userId: string,
    body: unknown,
    idempotencyHeader: unknown,
    prepare: Prepare,
    keep: () => () => void,
  ): Promise<SendAnswer> {
    const missing = missingSendFields(body);
    if (missing) return { status: 400, body: { error: missing } };
    const b = body as { undoSeconds?: unknown; draft?: unknown };
    const key = IdempotencyCache.key(idempotencyHeader);

    if (key) {
      const cached = await this.idempotency.get(userId, key);
      const known = this.known(userId, cached);
      if (known) return known;
      if (cached && typeof cached === 'object' && 'pending' in cached) {
        const answer = cached;
        const replay = this.replayHeld(answer);
        // Never started and well past its time: its process stopped before delivering (a crash). The key is
        // freed and this sends anew. Before that, a live replica may still start it: replay.
        if (this.now() <= Date.parse(answer.sendAt) + HELD_LOST_AFTER_MS) return replay;
        // Compare and delete: of two retries past the window, only the one that frees this exact answer
        // sends; the other finds the key taken (or already freed and taken again) and gets 409.
        if (!(await this.idempotency.releaseLost(userId, key, answer.pendingId)))
          return { status: 409, body: { error: ALREADY_SENDING } };
        this.log.warn({ pendingId: answer.pendingId }, 'held send lost before delivery: sending it again');
      }
    }

    let delivery: Delivery;
    try {
      delivery = await prepare(validateSendInput(body, { allowPgp: true }));
    } catch (err) {
      if (err instanceof SendError)
        return { status: err.status, body: { error: err.message, ...(err.code ? { code: err.code } : {}) } };
      throw err;
    }
    const draft =
      b.draft && typeof b.draft === 'object' && !Array.isArray(b.draft) ? (b.draft as DraftPointer) : null;
    const job: Delivery = {
      ...delivery,
      draft: draft
        ? {
            uid: draft.uid,
            folder: draft.folder,
            accountId: draft.accountId,
            ...(draft.encrypted === true ? { encrypted: true } : {}),
          }
        : null,
    };

    if (key && !(await this.idempotency.reserve(userId, key)))
      return { status: 409, body: { error: ALREADY_SENDING } };
    // Once the message may have left, a failing key store must not turn the answer into an error: it is
    // logged, and the marker lapses on its own or the answer is not replayed.
    const free = async () => {
      if (!key) return;
      try {
        await this.idempotency.release(userId, key);
      } catch (err) {
        this.log.warn({ err }, 'idempotency key release failed');
      }
    };
    const remember = async (r: SendResult | StoredHeldAnswer | typeof MAYBE_SENT_MARK) => {
      if (!key) return;
      try {
        await this.idempotency.store(userId, key, r);
      } catch (err) {
        this.log.error({ err }, 'idempotency key store failed: a retry of this send may send it again');
      }
    };
    // After `remember`: a retry whose files are gone finds the answer to replay.
    const freeUploads = async () => {
      if (!job.uploads?.length) return;
      await this.deps.bookkeeping
        .freeUploads?.(userId, job.uploads)
        .catch((err) => this.log.warn({ err }, 'uploads of a sent message not freed'));
    };
    // A failed delivery frees the key for a retry, unless the message may have gone out: then the key
    // keeps the "may have been sent" mark, and a retry gets 409 check_sent instead of sending it twice.
    const settleFailure = async (err: unknown): Promise<boolean> => {
      if (!mayHaveBeenDelivered(err)) {
        await free();
        return false;
      }
      this.log.warn({ err }, 'smtp send may have been delivered: kept its idempotency key, not retried');
      await remember(MAYBE_SENT_MARK);
      return true;
    };
    // The held answer is stored before the job writes anything under the key: a held send started at once
    // (shutdown) must not have its `started` marker, its result or its release overwritten by it.
    let answerIsStored: () => void = () => {};
    const answerStored = new Promise<void>((r) => {
      answerIsStored = r;
    });

    let stored: HeldAnswer | null = null;

    const ms = holdMs(b.undoSeconds);
    if (ms > 0) {
      const done = keep();
      const { id, sendAt } = this.held.hold({
        userId,
        delayMs: ms,
        run: async (accepted, awaiting) => {
          await answerStored;
          // Before SMTP: from here a retry that cannot find this job must not send again. Without the mark
          // a retry after a crash could send it a second time, so no mark, no SMTP: the send fails (the
          // client reopens the message) and the key is freed for the retry.
          if (stored && !(await this.markStarted(userId, key, { ...stored, started: true }))) {
            await free();
            done();
            throw new HeldStartError();
          }
          try {
            const result = await deliverAndRecord(job, this.deps, {
              onAccepted: () => accepted({ ok: true }),
              onAwaitingAnswer: awaiting,
            });
            await remember(result);
            await freeUploads();
            return result;
          } catch (err) {
            if (await settleFailure(err)) throw new MaybeSentError(err);
            throw err;
          } finally {
            done();
          }
        },
        // Undo frees the key, so the reopened message can be sent again.
        onCancel: () => {
          done();
          return free();
        },
      });
      const answer: HeldAnswer = {
        ok: true,
        pending: true,
        pendingId: id,
        sendAt,
        remainingMs: this.remaining(sendAt),
      };
      stored = answer;
      try {
        await remember(answer);
      } finally {
        answerIsStored();
      }
      return { status: 202, body: answer };
    }

    try {
      const result = await deliverAndRecord(job, this.deps);
      await remember(result);
      await freeUploads();
      return { status: 200, body: result };
    } catch (err) {
      if (await settleFailure(err)) return { status: 500, body: { error: MAYBE_SENT, code: CHECK_SENT } };
      if (err instanceof DeliveryError) {
        return {
          // Sending switched off (SMTP_DISABLED) is the server's state, not a failed delivery.
          status: err.publicCode === SMTP_DISABLED_CODE ? 503 : 500,
          body: { error: err.publicMessage, ...(err.publicCode ? { code: err.publicCode } : {}) },
          ...(err.saysWhy ? { saysWhy: true as const } : {}),
        };
      }
      throw err;
    }
  }
}
