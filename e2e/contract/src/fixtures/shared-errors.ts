import { canRunBare } from '../plan.ts';
import { type AnyRoute, pathParams } from '../routes.ts';
import { DAV_ERRORS } from './dav-errors.ts';
import { invitedUser, NO_ID } from './helpers.ts';
import { REJECTIONS, rejectionCases } from './rejections.ts';
import { SEND_ERRORS } from './send-errors.ts';
import type { DomainFixtures, FixtureCase } from './types.ts';

/**
 * The two answers every route with path params shares: an id that is no id is a 400 before any lookup, an id
 * nobody owns is a 404. Added to the fixtures of the routes listed in `ID_ERRORS` (id -> what the route needs
 * besides its path to get that far), by `withIdErrors` in `index.ts`. A route whose answers differ keeps its own
 * cases in its domain file.
 */
export type IdErrorSetup = {
  /** The statuses to provoke: `malformed` (400) and/or `unknown` (404). Both when left out. */
  only?: 'malformed' | 'unknown';
  query?: Record<string, string>;
  body?: object;
};

export function idErrorCases(route: AnyRoute, setup: IdErrorSetup): FixtureCase[] {
  const names = pathParams(route.path);
  const fill = (value: string) => Object.fromEntries(names.map((n) => [n, value]));
  const statuses = Object.keys(route.responses).map(Number);
  const hasBody = route.method !== 'GET' && route.method !== 'DELETE';
  const common = {
    ...(setup.query ? { query: setup.query } : {}),
    ...(hasBody ? { body: setup.body ?? {} } : {}),
  };
  const cases: FixtureCase[] = [];
  if (setup.only !== 'unknown' && statuses.includes(400)) {
    cases.push({
      name: 'malformed id',
      params: fill('not-an-id'),
      ...common,
      invalidInput: true,
      expectStatus: 400,
      legacySkip: LEGACY,
    });
  }
  if (setup.only !== 'malformed' && statuses.includes(404)) {
    cases.push({ name: 'unknown id', params: fill(NO_ID), ...common, expectStatus: 404, legacySkip: LEGACY });
  }
  return cases;
}

/**
 * A signed-in user who is not an admin gets 403 from every admin route, whatever the body (the guard runs
 * first). The invited user of `invitedUser` is one.
 */
export function forbiddenCase(route: AnyRoute): FixtureCase {
  const names = pathParams(route.path);
  const hasBody = route.method !== 'GET' && route.method !== 'DELETE';
  return {
    name: 'not an admin',
    client: async (ctx) => (await invitedUser(ctx, 'forbidden')).client,
    params: Object.fromEntries(names.map((n) => [n, NO_ID])),
    ...(hasBody ? { body: {} } : {}),
    invalidInput: true,
    expectStatus: 403,
    legacySkip: LEGACY,
  };
}

const LEGACY = 'error answers of the new backend: the old one differs in wording or status (see the specs)';

/** Admin routes whose 403 is not the plain guard (it needs more than a non-admin session). */
export const FORBIDDEN_EXCEPT: Record<string, string> = {};

/** Routes that get the id error cases. */
export const ID_ERRORS: Record<string, IdErrorSetup> = {
  'accounts.update': {},
  'accounts.delete': {},
  'accounts.reconnect': {},
  'accounts.listAliases': {},
  'accounts.createAlias': { only: 'malformed' },
  'accounts.updateAlias': { only: 'malformed' },
  'accounts.deleteAlias': {},
  'accounts.reindex': {},
  'admin.updateUser': { only: 'malformed' },
  'admin.deleteUser': {},
  'admin.disableUserTotp': {},
  'admin.setUserPassword': { only: 'malformed' },
  'admin.listUserIdentities': {},
  'admin.unlinkUserIdentity': { only: 'malformed' },
  'admin.deleteInvite': { only: 'malformed' },
  'admin.updateOidcProvider': { only: 'malformed' },
  'admin.deleteOidcProvider': { only: 'malformed' },
  'contacts.get': { only: 'unknown' },
  'contacts.update': { only: 'unknown' },
  'contacts.delete': { only: 'unknown' },
  'mail.setRead': { only: 'malformed' },
  'mail.setStar': { only: 'malformed' },
  'mail.deleteMessage': {},
  'mail.copyMessage': { only: 'malformed' },
  'mail.markSpam': {},
  'mail.markHam': {},
  'mail.snooze': { only: 'malformed' },
  'mail.changeSnooze': { only: 'malformed' },
  'mail.unsnooze': {},
  'mail.setCategory': { only: 'malformed' },
  'mail.pinMessage': { only: 'malformed' },
  'mail.unsubscribe': {},
  'mail.listFolders': { only: 'unknown' },
  'mail.getMessage': {},
  'mail.getBody': {},
  'mail.renderBody': {},
  'mail.getHeaders': {},
  'mail.getBcc': {},
  'mail.getReactions': {},
  'mail.getAttachment': {},
  'mail.getAttachmentThumbnail': {},
  'mail.getAttachmentScan': {},
  'mail.getAttachmentsZip': {},
  'mail.getImage': { only: 'malformed', query: { u: 'https://example.com/x.png' } },
  'mail.getRawMessage': {},
  'mailSend.sendStatus': { only: 'malformed' },
  'mailSend.cancelSend': { only: 'malformed' },
  'mailSend.sendHeldNow': { only: 'malformed' },
  'mailSend.getReadReceipt': {},
  'mailSend.answerReadReceipt': { only: 'malformed' },
  'mailSend.getQuote': {},
  'mailSend.getReplyDraft': {},
  'mailSend.getScheduled': { only: 'unknown' },
  'mailSend.holdScheduled': { only: 'unknown' },
  'mailSend.sendScheduledNow': { only: 'unknown' },
  'mailSend.resumeScheduled': { only: 'unknown' },
  'mailSend.sendScheduledAnyway': { only: 'unknown' },
  'mailSend.markScheduledSent': { only: 'unknown' },
  'mailSend.cancelScheduled': { only: 'unknown' },
  'mailSend.restoreScheduled': { only: 'unknown' },
  'mailSend.deleteScheduled': { only: 'unknown' },
  'rules.update': { only: 'malformed' },
  'sieve.getScript': { only: 'unknown' },
  'sieve.saveVacation': { only: 'malformed' },
  'sieve.saveScript': { only: 'malformed' },
  'sieve.setActive': { only: 'unknown' },
  'signatures.delete': { only: 'unknown' },
};

/** Appends the id error cases to the fixtures of the routes of `ID_ERRORS`; a route with no fixture gets them alone. */
export function withIdErrors(
  files: readonly DomainFixtures[],
  routes: readonly AnyRoute[],
): readonly DomainFixtures[] {
  const byId = new Map(routes.map((r) => [r.id, r]));
  const extra: DomainFixtures = {};
  for (const [id, setup] of Object.entries(ID_ERRORS)) {
    const route = byId.get(id);
    if (!route) throw new Error(`ID_ERRORS names no route: ${id}`);
    extra[id] = idErrorCases(route, setup);
  }
  for (const id of Object.keys(REJECTIONS)) {
    const route = byId.get(id);
    if (!route) throw new Error(`REJECTIONS names no route: ${id}`);
    extra[id] = [...((extra[id] as FixtureCase[] | undefined) ?? []), ...rejectionCases(route, LEGACY)];
  }
  for (const [id, cases] of Object.entries({ ...SEND_ERRORS, ...DAV_ERRORS })) {
    if (!byId.has(id)) throw new Error(`SEND_ERRORS or DAV_ERRORS names no route: ${id}`);
    extra[id] = [...((extra[id] as FixtureCase[] | undefined) ?? []), ...cases];
  }
  const own = new Set(files.flatMap((f) => Object.keys(f)));
  for (const route of routes) {
    if (route.id.startsWith('admin.') && route.id in FORBIDDEN_EXCEPT === false && route.responses[403]) {
      // A route with a fixture of any kind no longer runs bare: keep its plain call.
      const bare: FixtureCase[] = !own.has(route.id) && canRunBare(route) ? [{ name: 'ok' }] : [];
      extra[route.id] = [...((extra[route.id] as FixtureCase[] | undefined) ?? bare), forbiddenCase(route)];
    }
  }
  const merged = files.map((file) => {
    const copy: Record<string, FixtureCase | readonly FixtureCase[]> = { ...file };
    for (const [id, cases] of Object.entries(extra)) {
      if (!(id in copy)) continue;
      const own = copy[id];
      copy[id] = [...(Array.isArray(own) ? own : [own as FixtureCase]), ...(cases as readonly FixtureCase[])];
      delete extra[id];
    }
    return copy;
  });
  return [...merged, extra];
}
