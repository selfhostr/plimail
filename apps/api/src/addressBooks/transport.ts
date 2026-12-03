// The network side of CardDAV: the pinned-IP fetch of the CalDAV transport (private addresses refused unless
// the admin allowed them, socket pinned to the checked address, plaintext only to a private address), with
// CARDDAV_READ_ONLY instead of CALDAV_READ_ONLY as its write switch, and the download budget of a sync.
import { AsyncLocalStorage } from 'node:async_hooks';
import { ResponseTooLargeError as CaldavTooLarge } from '@plimail/calendar';
import { type CarddavTransport, ResponseTooLargeError } from '@plimail/carddav';
import { type HostResolver, validateHost } from '../accounts/hosts.ts';
import { guardedPinnedFetch, type Policy } from '../calendar/transport.ts';
import { type TargetRule, withNeverReachable } from '../privateTargets.ts';
import { assertCarddavMethodAllowed } from './readOnly.ts';

type Fetch = (url: string, init: RequestInit, policy: Policy) => Promise<Response>;

const guarded = guardedPinnedFetch((method) => assertCarddavMethodAllowed(method));

/** One book's sync downloaded more than its budget: stopped before holding more. */
export class ReadBudgetError extends Error {
  readonly code = 'carddav_sync_too_large';
  readonly status = 507;
  readonly limit: number;
  constructor(limit: number) {
    super(`This address book is larger than ${Math.round(limit / (1024 * 1024))} MB to download`);
    this.name = 'ReadBudgetError';
    this.limit = limit;
  }
}

const budget = new AsyncLocalStorage<{ left: number; limit: number }>();

/** Runs `work` with at most `bytes` downloaded by the CardDAV requests it makes, all answers together. */
export function withReadBudget<T>(bytes: number, work: () => Promise<T>): Promise<T> {
  return budget.run({ left: bytes, limit: bytes }, work);
}

const NULL_BODY = new Set([101, 204, 205, 304]);

/**
 * `inner` with the budget of the running sync, if any: each answer (already buffered by the pinned fetch) is
 * counted, and the request asks for no more than what is left.
 */
export function budgeted(inner: Fetch): Fetch {
  return async (url, init, policy) => {
    const left = budget.getStore();
    if (!left) return inner(url, init, policy);
    if (left.left <= 0) throw new ReadBudgetError(left.limit);
    const own = policy.maxBytes ?? Number.POSITIVE_INFINITY;
    const cap = Math.min(own, left.left);
    const res = await inner(url, init, { ...policy, maxBytes: cap }).catch((err: unknown) => {
      // Cut by the budget rather than by the request's own cap: say which.
      if (err instanceof CaldavTooLarge && cap < own) throw new ReadBudgetError(left.limit);
      throw err;
    });
    if (NULL_BODY.has(res.status) || !res.body) return res;
    const body = await res.arrayBuffer();
    left.left -= body.byteLength;
    if (left.left < 0) throw new ReadBudgetError(left.limit);
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

const budgetedGuarded = budgeted(guarded);

/** The fetch every CardDAV request goes through. */
export async function carddavFetch(url: string, init: RequestInit, policy: Policy): Promise<Response> {
  try {
    return await budgetedGuarded(url, init, policy);
  } catch (err) {
    // The CardDAV client knows its own error class for "answer too large".
    if (err instanceof CaldavTooLarge) throw new ResponseTooLargeError(err.limit);
    throw err;
  }
}

/** `targets` replaces the production rule of privateTargets.ts: only the lab tests pass one. */
export function carddavTransport(resolveHost: HostResolver, targets?: TargetRule): CarddavTransport {
  const check = (hostname: string, opts: { allowPrivate: boolean }) =>
    validateHost(hostname, resolveHost, opts);
  return {
    fetch: targets ? (url, init, policy) => carddavFetch(url, init, { ...policy, targets }) : carddavFetch,
    validateHost: targets?.allowLoopback ? check : withNeverReachable(check, resolveHost),
  };
}
