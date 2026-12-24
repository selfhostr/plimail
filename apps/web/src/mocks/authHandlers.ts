// Sign-in routes of the mock API, with a session that changes as on the server: sign in, lock, unlock,
// sign out. `localStorage['plimail.mock.session']` (`signedOut`, `locked`) picks the state the page starts
// in; the default is signed in, so every other screen opens as before.
//
// Mock accounts: any username with the password `wrong` is refused, `totp` asks for an authenticator
// code, `email` for an e-mailed code, `enroll` for the forced setup, `lent` is rate limited. Codes: `123456`.
// PIN: `1234` (`auth.setLockPin` changes it; without the current one only after a sign-in in this page). Taken username: `pris`. Invite token: `invitation`. Dead reset token: `expired`.
import { type RouteId, route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import * as fx from './fixtures.ts';
import { security } from './settings/security.ts';

type SessionState = 'signedIn' | 'signedOut' | 'locked';

const KEY = 'plimail.mock.session';

function initial(): SessionState {
  try {
    const stored = globalThis.localStorage?.getItem(KEY);
    if (stored === 'signedOut' || stored === 'locked') return stored;
  } catch {
    // storage blocked
  }
  return 'signedIn';
}

/** The name set from Réglages > Comptes (`auth.updateProfile`); `undefined`: the fixture's. */
let displayName: string | null | undefined;
/** Tests: the name goes back to the fixture's. */
export function resetProfileName() {
  displayName = undefined;
}

let state: SessionState = initial();
let wrongPins = 0;
let pin = '1234';
/** What the server keeps in `lockPinLength`: set with the PIN, learned at an unlock, unknown at start. */
let pinLength: number | null = null;
/** As the server's `reauthAt`: a sign-in in this page, until a lock (a PIN unlock is not a sign-in). */
let fresh = false;

/** Tests start each case signed in. */
export function resetMockSession(next: SessionState = 'signedIn') {
  state = next;
  wrongPins = 0;
  pin = '1234';
  pinLength = null;
  fresh = false;
}

/** `auth.setLockPin` / `auth.removeLockPin`: the 403 to answer, or null when the change may go on. */
function pinRefusal(currentPin: unknown): Response | null {
  if (typeof currentPin === 'string' && currentPin !== '') {
    return currentPin === pin ? null : err(403, 'Current PIN is incorrect');
  }
  return fresh
    ? null
    : err(403, 'Enter your current PIN, or sign in again to choose a new one.', { code: 'reauth_required' });
}

const CODE = '123456';
const json = (body: unknown, status = 200) => HttpResponse.json(body as never, { status });
const err = (status: number, error: string, extra: object = {}) => json({ error, ...extra }, status);
const signedIn = (extra: object = {}) => {
  state = 'signedIn';
  fresh = true;
  const { hasPassword: _p, hasLockPin: _l, lockPinLength: _n, locked: _k, ...user } = fx.me;
  return json({ user, ...extra });
};

function on(id: RouteId, resolve: (request: Request) => Response | Promise<Response>) {
  const r = route(id);
  const method = r.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete';
  return http[method](`*${r.path}`, ({ request }) => resolve(request));
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** A small black-and-white pattern standing in for the server's QR code. */
const QR =
  'data:image/svg+xml;base64,' +
  btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" shape-rendering="crispEdges"><rect width="7" height="7" fill="#fff"/>' +
      '<path d="M0 0h3v3H0zM4 0h3v3H4zM0 4h3v3H0zM4 4h1v1H4zM6 5h1v2H6zM4 6h1v1H4z" fill="#000"/></svg>',
  );

export function authHandlers() {
  return [
    on('auth.me', () => {
      if (state === 'signedOut') return err(401, 'Not authenticated');
      // Two-factor follows what Réglages > Sécurité did in this page, and starts as the fixture says.
      const totpEnabled = security.totpTouched ? security.totpEnabled : fx.me.totpEnabled;
      // The browser tests set `__mockNotAdmin` to sign in as a user who is not an admin.
      const isAdmin = fx.me.isAdmin && !(globalThis as { __mockNotAdmin?: boolean }).__mockNotAdmin;
      return json({
        user: {
          ...fx.me,
          ...(displayName === undefined ? {} : { displayName }),
          isAdmin,
          totpEnabled,
          hasLockPin: true,
          lockPinLength: pinLength,
          locked: state === 'locked',
        },
      });
    }),
    // The mock person has an address, so no reminder shows over the other screens.
    on('auth.getRecoveryEmail', () => json({ email: 'noe@example.org', pendingEmail: null })),
    on('auth.updateProfile', async (request) => {
      const b = await body(request);
      displayName =
        typeof b.displayName === 'string' && b.displayName.trim() !== '' ? b.displayName.trim() : null;
      return json({ ok: true, displayName });
    }),
    on('auth.registrationStatus', () => json({ open: true, internalAuthDisabled: false })),
    on('passkeys.status', () => json({ available: true, rpId: 'localhost' })),
    on('passkeys.loginOptions', () =>
      json({ options: { challenge: 'bW9jay1jaGFsbGVuZ2U', userVerification: 'required', timeout: 300000 } }),
    ),
    on('passkeys.loginVerify', () => signedIn()),
    on('auth.login', async (request) => {
      const { username, password } = await body(request);
      if (password === 'wrong') return err(401, 'Invalid credentials');
      if (username === 'lent') return err(429, 'Too many attempts. Please try again later.');
      if (username === 'totp') return json({ requiresTOTP: true, deviceTrustAvailable: true });
      if (username === 'email') {
        return json({ requiresEmailOTP: true, emailHint: 'n**e@example.com', deviceTrustAvailable: true });
      }
      if (username === 'enroll') return json({ requiresMFAEnrollment: true });
      return signedIn();
    }),
    on('auth.totpChallenge', async (request) =>
      (await body(request)).code === CODE ? signedIn() : err(401, 'Invalid code'),
    ),
    on('auth.sendEmailOtp', () => json({ ok: true, emailHint: 'n**e@example.com' })),
    on('auth.verifyEmailOtp', async (request) =>
      (await body(request)).code === CODE ? signedIn() : err(401, 'Invalid or expired code'),
    ),
    on('auth.enrollmentSetup', () => json({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', qrCode: QR })),
    on('auth.enrollmentEnable', async (request) =>
      (await body(request)).code === CODE
        ? signedIn({ recoveryCodes: ['a1b2c-d3e4f', 'g5h6j-k7m8n'] })
        : err(400, 'Invalid code, check your device clock and try again.'),
    ),
    on('auth.logout', () => {
      state = 'signedOut';
      return json({ ok: true, endSessionUrl: null });
    }),
    on('auth.lock', () => {
      state = 'locked';
      fresh = false;
      return json({ ok: true });
    }),
    on('auth.setLockPin', async (request) => {
      const b = await body(request);
      if (typeof b.pin !== 'string' || !/^\d{4,6}$/.test(b.pin)) return err(400, 'PIN must be 4 to 6 digits');
      const refused = pinRefusal(b.currentPin);
      if (refused) return refused;
      pin = b.pin;
      pinLength = b.pin.length;
      return json({ ok: true });
    }),
    on('auth.removeLockPin', async (request) => {
      const refused = pinRefusal((await body(request)).currentPin);
      return refused ?? json({ ok: true });
    }),
    on('auth.unlock', async (request) => {
      if ((await body(request)).pin !== pin) {
        // As the server: five wrong PINs end the session, each earlier one says how many tries are left.
        wrongPins += 1;
        if (wrongPins >= 5) {
          wrongPins = 0;
          state = 'signedOut';
          return json({ error: 'Too many attempts', signedOut: true }, 401);
        }
        return json({ error: 'Incorrect PIN', attemptsLeft: 5 - wrongPins }, 401);
      }
      wrongPins = 0;
      pinLength = pin.length;
      state = 'signedIn';
      return json({ ok: true });
    }),
    on('auth.register', async (request) =>
      (await body(request)).username === 'pris' ? err(409, 'Username already taken') : signedIn(),
    ),
    http.get(`*${route('auth.validateInvite').path}`, ({ params }) =>
      params.token === 'invitation'
        ? json({ valid: true, email: 'marc@example.com' })
        : err(404, 'Invalid or expired invite'),
    ),
    on('auth.forgotPassword', () => json({ ok: true })),
    on('auth.resetPassword', async (request) =>
      (await body(request)).token === 'expired'
        ? err(400, 'Invalid or expired reset link')
        : json({ ok: true }),
    ),
  ];
}
