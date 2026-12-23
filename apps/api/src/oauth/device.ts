// The sign-in with a code of personal Microsoft accounts (Outlook.com, Hotmail, Live, MSN): the OAuth 2.0 device
// authorization grant, RFC 8628, as the Microsoft identity platform implements it. Behaviour: specs/api/oauth.md,
// "Sign-in with a code".
//
// - The app is the one of the release (oauth/builtin.ts), a public client: no secret, no redirect, so it works on
//   any instance whatever its address. The endpoint is `consumers`: a work account cannot use it.
// - The device code and the tokens never leave the server: the client gets the short code the person types at
//   Microsoft, that page's address, and an id of ours that is worth nothing without the session that started it.
// - Nothing runs in the background: a check of the client asks Microsoft, at most once per interval, so a sign-in
//   nobody waits for any more links nothing.
// - One sign-in at a time per user, in memory: a restart ends it and the person takes a new code.

import { randomBytes } from 'node:crypto';
import type { Logger } from '@plimail/core';
import { scrubEmails } from '@plimail/core';
import {
  MICROSOFT_SIGNIN_SCOPE,
  postForm,
  type SignedIn,
  SignInError,
  signedInFrom,
  type TokenClient,
} from './signin.ts';
import { microsoftTokenUrl } from './tokens.ts';

export const DEVICE_TENANT = 'consumers';
export const MICROSOFT_DEVICE_URL = `https://login.microsoftonline.com/${DEVICE_TENANT}/oauth2/v2.0/devicecode`;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** RFC 8628, 3.2: the interval when the answer names none, and what `slow_down` adds to it for good (3.5). */
const DEFAULT_INTERVAL_S = 5;
const SLOW_DOWN_S = 5;
const MAX_INTERVAL_S = 60;
/** What Microsoft gives a code; a longer one is cut to it. */
const MAX_LIFETIME_S = 15 * 60;

const USER_CODE_RE = /^[A-Za-z0-9-]{4,32}$/;

/** The page the person is sent to is Microsoft's, or the answer is refused: the screen turns it into a link. */
function microsoftPage(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  const ours =
    /(?:^|\.)(?:microsoft\.com|microsoftonline\.com|live\.com)$/.test(url.hostname) &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password;
  return ours ? url.href : null;
}

export type DeviceErrorCode =
  | 'locked'
  | 'expired'
  | 'denied'
  | 'provider'
  | 'exchange'
  | 'identity'
  | 'no_refresh_token'
  | 'scope'
  | 'account_not_found'
  | 'wrong_account'
  | 'exists'
  | 'limit'
  | 'failed';

export type DeviceOutcome =
  | { status: 'done'; accountId: string; email: string; created: boolean }
  | { status: 'failed'; error: DeviceErrorCode; signedInAs?: string; expected?: string };

/** `retryAfter`: seconds until a check asks Microsoft again. */
export type DeviceCheck = { status: 'pending'; retryAfter: number } | DeviceOutcome;

export type DeviceCode = {
  id: string;
  userCode: string;
  verificationUri: string;
  /** Seconds. */
  expiresIn: number;
  interval: number;
};

/** Who asks: a sign-in answers only the session that started it. */
export type DeviceOwner = { userId: string; sessionId: string };

type Flow = DeviceOwner & {
  id: string;
  /** The account signed in again, null for a new one. */
  accountId: string | null;
  deviceCode: string;
  intervalMs: number;
  nextAt: number;
  expiresAt: number;
  /** Requests in a row Microsoft did not answer. */
  silences: number;
  busy: boolean;
  outcome: DeviceOutcome | null;
};

export class DeviceFlows {
  /** By user: starting again replaces the one before. */
  private readonly flows = new Map<string, Flow>();
  private readonly client: TokenClient & { tenantId: string };
  private readonly doFetch: typeof fetch;
  private readonly now: () => number;
  private readonly log: Pick<Logger, 'info' | 'warn'>;

  constructor(opts: {
    clientId: string;
    log: Pick<Logger, 'info' | 'warn'>;
    fetch?: typeof fetch;
    now?: () => number;
  }) {
    this.client = { provider: 'microsoft', clientId: opts.clientId, tenantId: DEVICE_TENANT };
    this.doFetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.log = opts.log;
  }

  /** Asks Microsoft for a code. Null when it gives none. */
  async start(owner: DeviceOwner, accountId: string | null): Promise<DeviceCode | null> {
    for (const [user, f] of this.flows) if (f.expiresAt <= this.now()) this.flows.delete(user);
    this.flows.delete(owner.userId);
    let answer: Awaited<ReturnType<typeof postForm>>;
    try {
      answer = await postForm(this.doFetch, MICROSOFT_DEVICE_URL, {
        client_id: this.client.clientId,
        scope: MICROSOFT_SIGNIN_SCOPE,
      });
    } catch (err) {
      this.log.warn({ err: scrubEmails(String((err as Error)?.message ?? err)) }, 'Microsoft gave no code');
      return null;
    }
    const a = answer.body;
    const deviceCode = typeof a.device_code === 'string' ? a.device_code : '';
    const userCode = typeof a.user_code === 'string' ? a.user_code.trim() : '';
    const verificationUri = microsoftPage(a.verification_uri);
    if (answer.status !== 200 || !deviceCode || !USER_CODE_RE.test(userCode) || !verificationUri) {
      this.log.warn({ status: answer.status, error: errorOf(a) }, 'Microsoft gave no code');
      return null;
    }
    const lifetime = Number(a.expires_in);
    const expiresIn = lifetime > 0 ? Math.min(lifetime, MAX_LIFETIME_S) : MAX_LIFETIME_S;
    const asked = Number(a.interval);
    const interval = asked > 0 ? Math.min(asked, MAX_INTERVAL_S) : DEFAULT_INTERVAL_S;
    const t = this.now();
    const id = randomBytes(24).toString('base64url');
    this.flows.set(owner.userId, {
      ...owner,
      id,
      accountId,
      deviceCode,
      intervalMs: interval * 1000,
      nextAt: t + interval * 1000,
      expiresAt: t + expiresIn * 1000,
      silences: 0,
      busy: false,
      outcome: null,
    });
    return { id, userCode, verificationUri, expiresIn, interval };
  }

  private find(owner: DeviceOwner, id: string): Flow | null {
    const flow = this.flows.get(owner.userId);
    return flow && flow.id === id && flow.sessionId === owner.sessionId ? flow : null;
  }

  /** The person gave up: whatever Microsoft answers from now on links nothing. False: there was none. */
  cancel(owner: DeviceOwner, id: string): boolean {
    return this.find(owner, id) !== null && this.flows.delete(owner.userId);
  }

  /**
   * Where the sign-in is, or null when there is none under this id for this session. Once Microsoft grants it,
   * `finish` links the account; it runs once, and not when the person cancelled or started again meanwhile. An
   * outcome is kept until the code would have expired, so an answer lost on the way can be asked for again.
   */
  async check(
    owner: DeviceOwner,
    id: string,
    finish: (signedIn: SignedIn, accountId: string | null) => Promise<DeviceOutcome>,
  ): Promise<DeviceCheck | null> {
    const flow = this.find(owner, id);
    if (!flow) return null;
    if (flow.outcome) return flow.outcome;
    const t = this.now();
    if (t >= flow.expiresAt) return this.end(flow, { status: 'failed', error: 'expired' });
    if (flow.busy || t < flow.nextAt) return this.pending(flow);
    flow.busy = true;
    try {
      const signedIn = await this.ask(flow);
      if (!signedIn) return this.pending(flow);
      if (this.find(owner, id) !== flow) return null;
      return this.end(flow, await finish(signedIn, flow.accountId));
    } catch (err) {
      if (!(err instanceof SignInError || err instanceof Refused)) throw err;
      this.log.info({ provider: 'microsoft', code: err.code }, 'sign-in with a code ended');
      return this.end(flow, { status: 'failed', error: err.code });
    } finally {
      flow.busy = false;
    }
  }

  private pending(flow: Flow): DeviceCheck {
    return { status: 'pending', retryAfter: Math.max(1, Math.ceil((flow.nextAt - this.now()) / 1000)) };
  }

  private end(flow: Flow, outcome: DeviceOutcome): DeviceOutcome {
    flow.outcome = outcome;
    flow.deviceCode = '';
    return outcome;
  }

  /** One request to the token endpoint: who signed in, null while they have not. Throws when it is over. */
  private async ask(flow: Flow): Promise<SignedIn | null> {
    const wait = (ms = flow.intervalMs) => {
      flow.nextAt = this.now() + ms;
      return null;
    };
    // RFC 8628, 3.5: less and less often while Microsoft does not answer, then as before.
    const backOff = () => {
      flow.silences += 1;
      return wait(Math.min(flow.intervalMs * 2 ** flow.silences, MAX_INTERVAL_S * 1000));
    };
    let answer: Awaited<ReturnType<typeof postForm>>;
    try {
      answer = await postForm(this.doFetch, microsoftTokenUrl(DEVICE_TENANT), {
        grant_type: DEVICE_GRANT,
        client_id: this.client.clientId,
        device_code: flow.deviceCode,
      });
    } catch {
      return backOff();
    }
    if (answer.status >= 500 || answer.status === 429) return backOff();
    flow.silences = 0;
    const a = answer.body;
    if (answer.status === 200) return signedInFrom(this.client, a, null, this.now());
    switch (errorOf(a)) {
      case 'authorization_pending':
        return wait();
      case 'slow_down':
        flow.intervalMs += SLOW_DOWN_S * 1000;
        return wait();
      // Microsoft's name for the refusal, and the RFC's.
      case 'authorization_declined':
      case 'access_denied':
        throw new Refused('denied');
      case 'expired_token':
      case 'bad_verification_code':
      // What the consumers endpoint answers for a device code it does not know (any more).
      case 'invalid_grant':
        throw new Refused('expired');
    }
    this.log.warn({ status: answer.status, error: errorOf(a) }, 'Microsoft refused the sign-in with a code');
    throw new Refused('exchange');
  }
}

class Refused extends Error {
  readonly code: 'denied' | 'expired' | 'exchange';
  constructor(code: 'denied' | 'expired' | 'exchange') {
    super(code);
    this.code = code;
  }
}

/** The error's name only: the description may quote what was sent. */
const errorOf = (a: Record<string, unknown>): string | null =>
  typeof a.error === 'string' && /^[a-z_]{1,64}$/.test(a.error) ? a.error : null;
