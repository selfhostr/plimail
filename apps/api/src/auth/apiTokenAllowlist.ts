// Every route an API token may call (specs/api/api-tokens.md#allowlist), by contract id, with the scope it needs.
// A route that is not here answers 403 to a token, including every route added later, until someone adds it on
// purpose. Never add the sign-in, session, device, token, admin or account-deletion routes: a token must not be
// able to make another credential, widen itself, or reach other users. apiTokenAllowlist.test.ts walks every
// route of the contract against this list.
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env.ts';
import type { Scope } from './apiTokens.ts';

export type AllowlistEntry = {
  /** Null: any valid token. */
  scope: Scope | null;
  /**
   * A refusal for a request the route takes from a browser but not from a token, read from the validated
   * input; null lets it through.
   */
  refuse?: (input: { body: unknown }) => string | null;
};

/**
 * `mailSend.send` from a token sends what the request holds and nothing else of the user's: no draft to delete
 * afterwards (an expunge), no other message or upload to attach (that would read mail without `mail:read`), no message
 * to mark as answered (a flag: `mail:organize`).
 */
const SEND_FIELDS_REFUSED = [
  'draft',
  'forwardedMessages',
  'forwardedAttachments',
  'uploadedAttachments',
  'handled',
];

function plainSend({ body }: { body: unknown }): string | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const used = SEND_FIELDS_REFUSED.filter((k) => b[k] !== undefined && b[k] !== null);
  return used.length ? `An API token cannot send with ${used.join(', ')}` : null;
}

export const API_TOKEN_ALLOWLIST: Readonly<Record<string, AllowlistEntry>> = Object.freeze({
  'apiTokens.self': { scope: null },
  // Not system.health: an admin's token would read every account's health there (monitors use HEALTH_TOKEN).
  'system.version': { scope: null },

  'accounts.list': { scope: 'mail:read' },
  'mail.listFolders': { scope: 'mail:read' },
  'mail.unreadCounts': { scope: 'mail:read' },
  'mail.listMessages': { scope: 'mail:read' },
  'mail.getThread': { scope: 'mail:read' },
  'mail.getMessage': { scope: 'mail:read' },
  'mail.getBody': { scope: 'mail:read' },
  'mail.getAttachment': { scope: 'mail:read' },
  'mail.getAttachmentScan': { scope: 'mail:read' },
  'search.messages': { scope: 'mail:read' },

  // Flags only: nothing a token does with this scope moves or deletes a message.
  'mail.bulkRead': { scope: 'mail:organize' },
  'mail.bulkStar': { scope: 'mail:organize' },

  'mailSend.send': { scope: 'mail:send', refuse: plainSend },
  'mailSend.sendStatus': { scope: 'mail:send' },
  'mailSend.cancelSend': { scope: 'mail:send' },

  // No other chat route: the token is not what authenticates here (the secret in the URL is), and the token's
  // user is never read. Listed so a monitoring tool that sends its token everywhere is not refused.
  'chat.webhookIngress': { scope: null },
});

export const API_TOKEN_NOT_ALLOWED = 'token_not_allowed';
export const API_TOKEN_SCOPE_MISSING = 'scope_missing';

/** Why a token may not call this route, or null when it may. */
export function apiTokenRefusal(
  routeId: string,
  scopes: readonly Scope[],
): { error: string; code: string } | null {
  const entry = Object.hasOwn(API_TOKEN_ALLOWLIST, routeId) ? API_TOKEN_ALLOWLIST[routeId] : undefined;
  if (!entry) return { error: 'This API token cannot be used for this request', code: API_TOKEN_NOT_ALLOWED };
  if (entry.scope && !scopes.includes(entry.scope)) {
    return { error: `This API token needs the ${entry.scope} scope`, code: API_TOKEN_SCOPE_MISSING };
  }
  return null;
}

/** The first guard of every route (route.ts): a token request this route does not take answers 403. */
export function apiTokenGate(routeId: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    // Routes outside `/api` (CardDAV discovery) have no session: no token reaches them.
    const token = c.get('session')?.apiToken;
    if (!token) return next();
    const refusal = apiTokenRefusal(routeId, token.scopes);
    return refusal ? c.json(refusal, 403) : next();
  };
}

export const API_TOKEN_FIELD_REFUSED = 'token_field_refused';

/**
 * After validation (route.ts): the entry's `refuse` for a token request, as a 403; null otherwise. `body` gives
 * the validated body, or for a raw-body route the JSON the request holds (read only for a token request).
 */
export async function apiTokenInputRefusal(
  c: Context<AppEnv>,
  routeId: string,
  body: () => Promise<unknown>,
): Promise<Response | null> {
  if (!c.get('session')?.apiToken) return null;
  const refuse = Object.hasOwn(API_TOKEN_ALLOWLIST, routeId)
    ? API_TOKEN_ALLOWLIST[routeId]?.refuse
    : undefined;
  if (!refuse) return null;
  const why = refuse({ body: await body() });
  return why ? c.json({ error: why, code: API_TOKEN_FIELD_REFUSED }, 403) : null;
}
