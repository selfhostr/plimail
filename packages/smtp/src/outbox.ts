import { type DeliverDeps, type Delivery, deliverAndRecord, type SendResult } from './deliver.ts';
import { DeliveryError, SendError } from './errors.ts';
import { SMTP_DISABLED_CODE } from './guard.ts';
import { type HeldAnswer, HeldSends, holdMs, IdempotencyCache } from './held.ts';
import { missingSendFields, type SendInput, validateSendInput } from './input.ts';
import type { DraftPointer } from './ports.ts';

// `POST /api/mail/send` without the HTTP: idempotency, the undo hold and the answers of
// specs/api/mail-send.md (mailSend.send). apps/api passes the body, the header and `prepare`, which
// resolves the identity, the forwarded content and the transport and builds the message (errors as
// SendError, answered as they are).

export type SendAnswer =
  | { status: 200; body: SendResult | HeldAnswer }
  | { status: 202; body: HeldAnswer }
  | { status: number; body: { error: string; code?: string } };

export type Prepare = (input: SendInput) => Promise<Delivery>;

const ALREADY_SENDING = 'This message is already being sent.';

export class Outbox {
  readonly held: HeldSends;
  readonly idempotency: IdempotencyCache;
  private readonly deps: DeliverDeps;
  private readonly now: () => number;

  constructor(
    deps: DeliverDeps,
    options: { held?: HeldSends; idempotency?: IdempotencyCache; now?: () => number } = {},
  ) {
    this.deps = deps;
    this.now = options.now ?? Date.now;
    this.held = options.held ?? new HeldSends({ now: this.now, ...(deps.log ? { log: deps.log } : {}) });
    this.idempotency = options.idempotency ?? new IdempotencyCache(this.now);
  }

  private remaining(sendAt: string): number {
    return Math.max(0, Date.parse(sendAt) - this.now());
  }

  async send(
    userId: string,
    body: unknown,
    idempotencyHeader: unknown,
    prepare: Prepare,
  ): Promise<SendAnswer> {
    const missing = missingSendFields(body);
    if (missing) return { status: 400, body: { error: missing } };
    const b = body as { undoSeconds?: unknown; draft?: unknown };
    const key = IdempotencyCache.key(idempotencyHeader);

    if (key) {
      const cached = this.idempotency.get(userId, key);
      if (cached === 'inflight') return { status: 409, body: { error: ALREADY_SENDING } };
      if (cached && !('pending' in cached)) return { status: 200, body: cached };
      if (cached && 'pending' in cached) {
        // A held send lost before it started was never delivered: the key is freed and this sends anew.
        if (this.held.status(userId, cached.pendingId).status !== 'lost') {
          return { status: 200, body: { ...cached, remainingMs: this.remaining(cached.sendAt) } };
        }
        this.idempotency.release(userId, key);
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
      draft: draft ? { uid: draft.uid, folder: draft.folder, accountId: draft.accountId } : null,
    };

    if (key && !this.idempotency.reserve(userId, key))
      return { status: 409, body: { error: ALREADY_SENDING } };
    const free = () => {
      if (key) this.idempotency.release(userId, key);
    };
    const remember = (r: SendResult | HeldAnswer) => {
      if (key) this.idempotency.store(userId, key, r);
    };

    const ms = holdMs(b.undoSeconds);
    if (ms > 0) {
      const { id, sendAt } = this.held.hold({
        userId,
        delayMs: ms,
        run: async (accepted) => {
          try {
            const result = await deliverAndRecord(job, this.deps, {
              onAccepted: () => accepted({ ok: true }),
            });
            remember(result);
            return result;
          } catch (err) {
            free();
            throw err;
          }
        },
        // Undo frees the key, so the reopened message can be sent again.
        onCancel: free,
      });
      const answer: HeldAnswer = {
        ok: true,
        pending: true,
        pendingId: id,
        sendAt,
        remainingMs: this.remaining(sendAt),
      };
      remember(answer);
      return { status: 202, body: answer };
    }

    try {
      const result = await deliverAndRecord(job, this.deps);
      remember(result);
      return { status: 200, body: result };
    } catch (err) {
      free();
      if (err instanceof DeliveryError) {
        return {
          // Sending switched off (SMTP_DISABLED) is the server's state, not a failed delivery.
          status: err.publicCode === SMTP_DISABLED_CODE ? 503 : 500,
          body: { error: err.publicMessage, ...(err.publicCode ? { code: err.publicCode } : {}) },
        };
      }
      throw err;
    }
  }
}
