// Server filters and the out-of-office reply over ManageSieve: specs/api/sieve.md. Contract:
// packages/contract/src/api/sieve.ts. The protocol, Plimail's script and where it is placed are @plimail/sieve;
// this module picks the account, the policy and the answers. Plimail generates only its own script,
// `plimail`; to make it run it activates it, or adds an include of it to the user's active script (never
// anything else); another script is replaced, or made inactive, only when the request says the user confirmed
// it. Every script is checked by the server (CHECKSCRIPT) before it is stored.
import { createHash } from 'node:crypto';
import { PLIMAIL_SIEVE_SCRIPT, sieveRoutes } from '@plimail/contract';
import {
  type FilterRule,
  fromFilterRules,
  generateScript,
  planPlacement,
  readScript,
  type ScriptRead,
  SieveError,
  type SieveFilters,
  type SieveRule,
  SieveScriptError,
  saveFilters,
  scriptForwardTargets,
  toFilterRules,
  UNAVAILABLE_CODES,
  validateFilterRules,
  validateFilters,
  validateVacation,
} from '@plimail/sieve';
import type { Context } from 'hono';
import type { z } from 'zod';
import type { AccountRow } from '../accounts/store.ts';
import { ownAddresses, recordSieveVacation } from '../autoreply/store.ts';
import type { AppEnv } from '../env.ts';
import { mappingsOf, roleFolder } from '../mail/store.ts';
import type { Api, InputPart } from '../route.ts';
import {
  addressKey,
  forwardUser,
  logForwardsAdded,
  newTargets,
  reauthForForwards,
  userAddressKeys,
} from '../security/forwards.ts';
import { appSieve, SieveAccountError, type SieveSession } from '../sieve/accountSieve.ts';
import {
  SIEVE_READ_ONLY_CODE,
  SIEVE_READ_ONLY_TEXT,
  SieveReadOnlyError,
  sieveReadOnly,
} from '../sieve/readOnly.ts';
import { UUID_RE } from './helpers.ts';

const [status, getScript, check, saveRules, saveVacation, saveScript, setActive, saveFiltersRoute] =
  sieveRoutes;

const MAX_SCRIPT_BYTES = 256 * 1024;
const MAX_NAME = 128;
/** Longest out-of-office subject. */
const MAX_SUBJECT = 200;
/** Each request is a login on the user's mail server: a few a minute is plenty for the editor. */
export const SIEVE_SESSIONS_PER_MINUTE = 20;

const NOT_FOUND = { error: 'Not found' } as const;

/**
 * Most `redirect` actions one filter may hold: Dovecot runs at most 4 per message by default
 * (`sieve_max_redirects`), and a filter that sends one message to many addresses is how a hijacked
 * mailbox leaks mail.
 */
export const MAX_REDIRECTS_PER_FILTER = 4;

/** Names the rules of Plimail's script as they are now: what `sieve.saveFilters` compares `revision` with. */
export function filtersRevision(rules: readonly SieveRule[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16);
}

/**
 * What the model does not check on redirects: the account's own addresses (its address, its login, its
 * aliases, each with any `+tag`: the server would send the message back to the same mailbox, again and again)
 * and too many targets in one filter. `own` holds `addressKey`s. Null when the filters are fine.
 */
function redirectProblem(
  rules: readonly SieveRule[],
  own: ReadonlySet<string>,
): { error: string; code: string; index: number } | null {
  for (const [index, rule] of rules.entries()) {
    const targets = rule.actions.flatMap((a) => (a.type === 'redirect' ? [a.address] : []));
    if (targets.some((t) => own.has(addressKey(t)))) {
      return { error: 'A filter cannot redirect to this same mailbox', code: 'redirect_loop', index };
    }
    if (targets.length > MAX_REDIRECTS_PER_FILTER) {
      return {
        error: `A filter may redirect to at most ${MAX_REDIRECTS_PER_FILTER} addresses`,
        code: 'too_many_redirects',
        index,
      };
    }
  }
  return null;
}

const validName = (name: string) =>
  name.length > 0 &&
  name.length <= MAX_NAME &&
  ![...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

/** Script text as the editor sends it: line ends become CRLF, as Sieve wants them. */
const crlf = (content: string) => content.replace(/\r?\n/g, '\r\n');

type Answer = { status: 200 | 400 | 401 | 403 | 404 | 409 | 429; body: Record<string, unknown> };

/** Every redirect target of a set of rules. */
const redirectsOf = (rules: readonly SieveRule[]) =>
  rules.flatMap((r) => r.actions.flatMap((a) => (a.type === 'redirect' ? [a.address] : [])));

type Gate = (before: readonly string[], after: readonly string[]) => Promise<Answer | null>;

/** A refusal built by another module (reauth), as an answer from inside a session. */
async function asAnswer(res: Response): Promise<Answer> {
  return { status: res.status as Answer['status'], body: (await res.json()) as Record<string, unknown> };
}

/** What Plimail's script holds now, as rules and reply to keep: nothing when absent or unreadable. */
function storedFilters(read: ScriptRead, trashFolder: string | null): SieveFilters {
  if (read.status === 'legacy') {
    return {
      rules: fromFilterRules(read.legacyRules ?? [], { trashFolder }),
      vacation: read.filters?.vacation ?? null,
    };
  }
  return read.filters ?? { rules: [], vacation: null };
}

/** Every rule of Plimail's script for the filters editor; null when it was edited by hand or cannot be read. */
function editableRules(read: ScriptRead, trashFolder: string | null): SieveRule[] | null {
  if (read.status === 'edited') return null;
  try {
    return storedFilters(read, trashFolder).rules;
  } catch {
    // an old-format `delete` rule with no Trash folder to read it back into
    return null;
  }
}

/** The rules in the form of the Server filters screen, or null when one of them does not fit it. */
function screenRules(read: ScriptRead, trashFolder: string | null): FilterRule[] | null {
  if (read.status === 'legacy') return read.legacyRules ?? [];
  return read.filters ? toFilterRules(read.filters.rules, { trashFolder }) : [];
}

export function registerSieveRoutes(api: Api): void {
  const { deps } = api;
  const sieve = appSieve(deps);

  /** The user's IMAP account, within the rate limit; otherwise the answer to send. */
  async function account(c: Context<AppEnv>, accountId: string): Promise<AccountRow | Response> {
    if (!UUID_RE.test(accountId)) return c.json(NOT_FOUND, 404);
    const userId = c.get('userId');
    const row = await deps.mailAccounts.store.find(userId, accountId);
    if (row?.protocol !== 'imap') return c.json(NOT_FOUND, 404);
    const limit = deps.mailAccounts.rateLimiter.consume(`sieve:${userId}`, SIEVE_SESSIONS_PER_MINUTE, 60_000);
    if (limit.limited) {
      return c.json(
        { error: 'Too many requests to the mail server; try again in a minute', code: 'rate_limited' },
        429,
      );
    }
    return row;
  }

  /** `503 sieve_read_only` while script writes are off; null otherwise. Write routes call it first. */
  const writesOff = (c: Context<AppEnv>) =>
    sieveReadOnly() ? c.json({ error: SIEVE_READ_ONLY_TEXT, code: SIEVE_READ_ONLY_CODE }, 503) : null;

  /**
   * What the old backend answered before it looked at the body: `503` while writes are off (write routes
   * only), then `404 Not found` for an `:accountId` that is not a UUID (its router param). Null otherwise.
   */
  function early(c: Context<AppEnv>, write: boolean): Response | null {
    return (
      (write ? writesOff(c) : null) ??
      (UUID_RE.test(c.req.param('accountId') ?? '') ? null : c.json(NOT_FOUND, 404))
    );
  }

  /** A body that failed its schema: `Script content is required` (a script write also checks its name first). */
  const invalidContent =
    (write: boolean, named: boolean) => (c: Context<AppEnv>, part: InputPart, e: z.ZodError) => {
      const answer = early(c, write);
      if (answer) return answer;
      if (named && !validName(c.req.param('name') ?? ''))
        return c.json({ error: 'Invalid script name' }, 400);
      return part === 'body' && e.issues.some((i) => i.path[0] === 'content')
        ? c.json({ error: 'Script content is required' }, 400)
        : c.json({ error: `Invalid ${part}` }, 400);
    };

  /** The answer for a failure; anything unexpected is rethrown (500). */
  function failure(c: Context<AppEnv>, err: unknown, accountId: string): Response {
    if (err instanceof SieveReadOnlyError)
      return c.json({ error: err.message, code: SIEVE_READ_ONLY_CODE }, 503);
    if (err instanceof SieveAccountError)
      return c.json({ error: err.message, code: `sieve_${err.code}` }, 400);
    if (err instanceof SieveScriptError) {
      if (err.code === 'managed_edited') {
        return c.json({ error: 'The Plimail script was edited by hand', code: 'plimail_edited' }, 409);
      }
      if (err.code === 'active_conflict' && err.active) {
        return c.json({ error: err.message, code: 'other_active', active: err.active }, 409);
      }
      return c.json({ error: err.message, code: err.code }, 400);
    }
    if (!(err instanceof SieveError)) throw err;
    deps.log.warn({ accountId, code: err.code, serverCode: err.serverCode }, 'sieve: request failed');
    if (err.code === 'rejected') {
      return c.json({ error: err.message, code: 'sieve_rejected', serverCode: err.serverCode }, 422);
    }
    if (err.code === 'auth_failed') return c.json({ error: err.message, code: 'sieve_auth_failed' }, 502);
    if (err.code === 'host_refused') return c.json({ error: err.message, code: 'sieve_host_refused' }, 400);
    if (err.code === 'invalid_argument')
      return c.json({ error: err.message, code: 'sieve_invalid_argument' }, 400);
    const code = UNAVAILABLE_CODES.has(err.code) ? 'sieve_unavailable' : 'sieve_failed';
    return c.json({ error: err.message, code }, 502);
  }

  /**
   * The re-authentication a NEW external forward target needs (specs/api/sieve.md#forwarding-to-a-new-address):
   * `gate` decides inside the session, from the script as it is, and `done` logs the targets once saved.
   */
  async function forwardGate(c: Context<AppEnv>, row: AccountRow, given: unknown) {
    // read before the session: its advisory lock holds a pooled connection
    const own = await userAddressKeys(deps.db, c.get('userId'));
    if (row.auth_user) own.add(addressKey(row.auth_user));
    const user = await forwardUser(c);
    let added: string[] = [];
    const gate: Gate = async (before, after) => {
      added = newTargets(before, after, own);
      const refused = await reauthForForwards(c, user, added, given);
      return refused ? asAnswer(refused) : null;
    };
    return { gate, done: (via: string) => logForwardsAdded(c, added, via) };
  }

  /** The Trash folder `delete` rules file into, or null when the account has none. */
  const trashOf = (row: AccountRow) => roleFolder(deps.db, row.id, mappingsOf(row.folder_mappings), 'trash');

  /** A raw script from the editor: stored as given, after the checks of specs/api/sieve.md#sievesavescript. */
  async function storeRaw(
    session: SieveSession,
    opts: {
      name: string;
      content: string;
      activate: boolean;
      overwrite: boolean;
      replaceActive: boolean;
      /** Sees the forward targets of the script before and after; an answer refuses the save. */
      gate: Gate;
    },
  ): Promise<Answer> {
    const scripts = await session.listScripts();
    const exists = scripts.some((s) => s.name === opts.name);
    const active = scripts.find((s) => s.active)?.name ?? null;
    if (exists && opts.name !== PLIMAIL_SIEVE_SCRIPT && !opts.overwrite) {
      return {
        status: 409,
        body: {
          error: `The script "${opts.name}" was not written by Plimail`,
          code: 'not_plimail',
          name: opts.name,
        },
      };
    }
    if (opts.activate && active && active !== opts.name && !opts.replaceActive) {
      return {
        status: 409,
        body: { error: `"${active}" is the active script`, code: 'other_active', active },
      };
    }
    const before = exists ? scriptForwardTargets(await session.getScript(opts.name)) : [];
    const refused = await opts.gate(before, scriptForwardTargets(opts.content));
    if (refused) return refused;
    const { warnings } = await session.checkScript(opts.content);
    await session.putScript(opts.name, opts.content);
    if (opts.activate && active !== opts.name) await session.setActive(opts.name);
    return { status: 200, body: { ok: true, warnings, active: opts.activate ? opts.name : active } };
  }

  /**
   * Plimail's script rebuilt by `update` from what it holds now, then placed so that it runs. With
   * `activate: false` it is only stored; with `replaceActive` it becomes the active script; otherwise
   * `saveFilters` activates it, or includes it in the user's active script, or refuses (`other_active`).
   */
  async function storeManaged(
    session: SieveSession,
    opts: {
      update: (current: SieveFilters) => SieveFilters;
      trashFolder: string | null;
      activate: boolean;
      overwrite: boolean;
      replaceActive: boolean;
      /** The `revision` the client edited: the save is refused (`409 stale`) when the rules changed since. */
      revision?: string | undefined;
      /** Sees the forward targets of the script before and after; an answer refuses the save. */
      gate?: Gate;
    },
  ): Promise<Answer> {
    const scripts = await session.listScripts();
    const active = scripts.find((s) => s.active)?.name ?? null;
    const own = scripts.some((s) => s.name === PLIMAIL_SIEVE_SCRIPT)
      ? await session.getScript(PLIMAIL_SIEVE_SCRIPT)
      : null;
    const read = readScript(own);
    if (read.status === 'edited' && !opts.overwrite) {
      return {
        status: 409,
        body: { error: 'The Plimail script was edited by hand', code: 'plimail_edited' },
      };
    }
    const current = storedFilters(read, opts.trashFolder);
    if (opts.revision !== undefined && opts.revision !== filtersRevision(current.rules)) {
      return {
        status: 409,
        body: { error: 'The server filters changed since they were loaded', code: 'stale' },
      };
    }
    const filters = opts.update(current);
    const refused = await opts.gate?.(scriptForwardTargets(own ?? ''), redirectsOf(filters.rules));
    if (refused) return refused;
    if (opts.activate && !opts.replaceActive) {
      const placed = await saveFilters(session, filters, { force: opts.overwrite });
      return {
        status: 200,
        body: { ok: true, warnings: null, active: placed.active, placement: placed.placement },
      };
    }
    const content = generateScript(filters, { extensions: session.capabilities.sieve });
    const { warnings } = await session.checkScript(content);
    await session.putScript(PLIMAIL_SIEVE_SCRIPT, content);
    if (opts.activate && active !== PLIMAIL_SIEVE_SCRIPT) await session.setActive(PLIMAIL_SIEVE_SCRIPT);
    return {
      status: 200,
      body: { ok: true, warnings, active: opts.activate ? PLIMAIL_SIEVE_SCRIPT : active },
    };
  }

  api.route(status, async (c, { params }) => {
    const row = await account(c, params.accountId);
    if (row instanceof Response) return row;
    try {
      const trashFolder = await trashOf(row);
      const state = await sieve.run(row, async (session) => {
        const scripts = await session.listScripts();
        const own = scripts.some((s) => s.name === PLIMAIL_SIEVE_SCRIPT);
        const content = own ? await session.getScript(PLIMAIL_SIEVE_SCRIPT) : null;
        const active = scripts.find((s) => s.active)?.name ?? null;
        const activeContent =
          active === null
            ? ''
            : active === PLIMAIL_SIEVE_SCRIPT
              ? (content ?? '')
              : await session.getScript(active);
        const plan = planPlacement(
          active === null ? null : { name: active, content: activeContent },
          session.capabilities.sieve,
        );
        const placement =
          plan.kind === 'active' ? 'active' : plan.kind === 'included' ? 'included' : 'inactive';
        const read = readScript(content);
        const rules = screenRules(read, trashFolder);
        const stored = editableRules(read, trashFolder);
        return {
          supported: true as const,
          implementation: session.capabilities.implementation,
          extensions: session.capabilities.sieve,
          scripts,
          active,
          otherActive: active && active !== PLIMAIL_SIEVE_SCRIPT && placement !== 'included' ? active : null,
          placement,
          canInclude: plan.kind !== 'conflict',
          writable: !sieveReadOnly(),
          plimail: {
            exists: own,
            managed: (read.status === 'managed' || read.status === 'legacy') && rules !== null,
            rules: rules ?? [],
            vacation: read.filters?.vacation ?? null,
            content,
            filters: stored,
            ...(stored ? { revision: filtersRevision(stored) } : {}),
          },
        };
      });
      return c.json(state, 200);
    } catch (err) {
      if (err instanceof SieveAccountError && err.code === 'oauth_unsupported') {
        return c.json({ supported: false as const, reason: 'oauth' }, 200);
      }
      if (err instanceof SieveError && err.code !== 'host_refused' && UNAVAILABLE_CODES.has(err.code)) {
        deps.log.info({ accountId: row.id, code: err.code }, 'sieve: server filters unavailable');
        return c.json({ supported: false as const, reason: err.code }, 200);
      }
      return failure(c, err, row.id);
    }
  });

  api.route(getScript, async (c, { params }) => {
    const first = early(c, false);
    if (first) return first;
    if (!validName(params.name)) return c.json({ error: 'Invalid script name' }, 400);
    const row = await account(c, params.accountId);
    if (row instanceof Response) return row;
    try {
      const content = await sieve.run(row, (session) => session.getScript(params.name));
      return c.json({ name: params.name, content }, 200);
    } catch (err) {
      return failure(c, err, row.id);
    }
  });

  api.route(
    check,
    async (c, { params, body }) => {
      const first = early(c, false);
      if (first) return first;
      if (Buffer.byteLength(body.content, 'utf8') > MAX_SCRIPT_BYTES) {
        return c.json({ error: 'Script is too large' }, 400);
      }
      const row = await account(c, params.accountId);
      if (row instanceof Response) return row;
      try {
        return c.json(await sieve.run(row, (session) => session.checkScript(crlf(body.content))), 200);
      } catch (err) {
        return failure(c, err, row.id);
      }
    },
    { onInvalid: invalidContent(false, false) },
  );

  api.route(
    saveRules,
    async (c, { params, body }) => {
      const first = early(c, true);
      if (first) return first;
      const rules = validateFilterRules(body.rules);
      if (!rules.ok) {
        return c.json(
          {
            error: rules.error,
            code: 'invalid_rule',
            ...(rules.index === undefined ? {} : { index: rules.index }),
          },
          400,
        );
      }
      const row = await account(c, params.accountId);
      if (row instanceof Response) return row;
      const folders = [
        ...new Set(rules.value.flatMap((r) => (r.action === 'move' && r.folder ? [r.folder] : []))),
      ];
      if (folders.length) {
        const known = await deps.db
          .selectFrom('folders')
          .select('path')
          .where('account_id', '=', row.id)
          .where('path', 'in', folders)
          .execute();
        const have = new Set(known.map((f) => f.path));
        const unknown = folders.find((f) => !have.has(f));
        if (unknown) return c.json({ error: `No folder named "${unknown}"`, code: 'unknown_folder' }, 400);
      }
      const trashFolder = await trashOf(row);
      const forwards = await forwardGate(c, row, body.currentPassword);
      try {
        const answer = await sieve.run(row, (session) =>
          storeManaged(session, {
            update: (current) => ({
              rules: fromFilterRules(rules.value, { trashFolder }),
              vacation: current.vacation,
            }),
            trashFolder,
            activate: body.activate !== false,
            overwrite: body.overwrite === true,
            replaceActive: body.replaceActive === true,
            gate: forwards.gate,
          }),
        );
        if (answer.status === 200) await forwards.done('sieve.saveRules');
        return c.json(answer.body as never, answer.status);
      } catch (err) {
        return failure(c, err, row.id);
      }
    },
    {
      onInvalid: (c, part) =>
        early(c, true) ??
        (part === 'body'
          ? c.json({ error: 'Rules must be a list', code: 'invalid_rule' }, 400)
          : c.json({ error: `Invalid ${part}` }, 400)),
    },
  );

  api.route(
    saveVacation,
    async (c, { params, body }) => {
      const first = early(c, true);
      if (first) return first;
      const vacation = validateVacation(body.vacation);
      if (!vacation.ok) return c.json({ error: vacation.error, code: 'invalid_vacation' }, 400);
      // The shared model allows a longer subject; the screen and the old backend stop at 200 characters.
      if (vacation.value.subject.length > MAX_SUBJECT) {
        return c.json({ error: 'Invalid subject', code: 'invalid_vacation' }, 400);
      }
      const row = await account(c, params.accountId);
      if (row instanceof Response) return row;
      // The rules already stored are kept; `delete` among them needs the Trash folder.
      const trashFolder = await trashOf(row);
      try {
        const answer = await sieve.run(row, (session) =>
          storeManaged(session, {
            update: (current) => ({ rules: current.rules, vacation: vacation.value }),
            trashFolder,
            activate: body.activate !== false,
            overwrite: body.overwrite === true,
            replaceActive: body.replaceActive === true,
          }),
        );
        // The out-of-office reply page reads the same vacation: keep its settings in step (one engine).
        if (answer.status === 200) {
          await recordSieveVacation(deps.db, { accountId: row.id, userId: c.get('userId') }, vacation.value);
        }
        return c.json(answer.body as never, answer.status);
      } catch (err) {
        return failure(c, err, row.id);
      }
    },
    {
      onInvalid: (c, part) =>
        early(c, true) ??
        (part === 'body'
          ? c.json({ error: 'Invalid out-of-office reply', code: 'invalid_vacation' }, 400)
          : c.json({ error: `Invalid ${part}` }, 400)),
    },
  );

  api.route(
    saveScript,
    async (c, { params, body }) => {
      const first = early(c, true);
      if (first) return first;
      if (!validName(params.name)) return c.json({ error: 'Invalid script name' }, 400);
      if (Buffer.byteLength(body.content, 'utf8') > MAX_SCRIPT_BYTES) {
        return c.json({ error: 'Script is too large' }, 400);
      }
      const row = await account(c, params.accountId);
      if (row instanceof Response) return row;
      const forwards = await forwardGate(c, row, body.currentPassword);
      try {
        const answer = await sieve.run(row, (session) =>
          storeRaw(session, {
            name: params.name,
            content: crlf(body.content),
            activate: body.activate === true,
            overwrite: body.overwrite === true,
            replaceActive: body.replaceActive === true,
            gate: forwards.gate,
          }),
        );
        if (answer.status === 200) await forwards.done('sieve.saveScript');
        return c.json(answer.body as never, answer.status);
      } catch (err) {
        return failure(c, err, row.id);
      }
    },
    { onInvalid: invalidContent(true, true) },
  );

  api.route(
    setActive,
    async (c, { params, body }) => {
      const first = early(c, true);
      if (first) return first;
      const name = body.name ?? null;
      if (name !== null && !validName(name)) return c.json({ error: 'Invalid script name' }, 400);
      const row = await account(c, params.accountId);
      if (row instanceof Response) return row;
      try {
        const answer = await sieve.run(row, async (session): Promise<Answer> => {
          const scripts = await session.listScripts();
          const active = scripts.find((s) => s.active)?.name ?? null;
          if (name !== null && !scripts.some((s) => s.name === name)) {
            return { status: 404, body: { error: 'No such script' } };
          }
          if (active && active !== name && active !== PLIMAIL_SIEVE_SCRIPT && body.replaceActive !== true) {
            return {
              status: 409,
              body: { error: `"${active}" is the active script`, code: 'other_active', active },
            };
          }
          if (active !== name) await session.setActive(name);
          return { status: 200, body: { ok: true, active: name } };
        });
        return c.json(answer.body as never, answer.status);
      } catch (err) {
        return failure(c, err, row.id);
      }
    },
    {
      onInvalid: (c, part) =>
        early(c, true) ?? c.json({ error: part === 'body' ? 'Invalid script name' : `Invalid ${part}` }, 400),
    },
  );

  api.route(
    saveFiltersRoute,
    async (c, { params, body }) => {
      const first = early(c, true);
      if (first) return first;
      const checked = validateFilters({ rules: body.filters, vacation: null });
      if (!checked.ok) {
        return c.json(
          {
            error: checked.error,
            code: 'invalid_rule',
            ...(checked.index === undefined ? {} : { index: checked.index }),
          },
          400,
        );
      }
      const rules = checked.value.rules;
      const row = await account(c, params.accountId);
      if (row instanceof Response) return row;
      const own = new Set((await ownAddresses(deps.db, row.id)).map(addressKey));
      for (const a of [row.email_address, row.auth_user]) if (a) own.add(addressKey(a));
      const unsafe = redirectProblem(rules, own);
      if (unsafe) return c.json(unsafe, 400);
      // A filter that is off never files anything: its folder may be gone (renamed, deleted) without blocking a save.
      const live = rules.filter((r) => r.enabled !== false);
      const folders = [
        ...new Set(live.flatMap((r) => r.actions.flatMap((a) => (a.type === 'fileinto' ? [a.folder] : [])))),
      ];
      if (folders.length) {
        const known = await deps.db
          .selectFrom('folders')
          .select('path')
          .where('account_id', '=', row.id)
          .where('path', 'in', folders)
          .execute();
        const have = new Set(known.map((f) => f.path));
        const unknown = folders.find((f) => !have.has(f));
        if (unknown) {
          const index = rules.findIndex(
            (r) =>
              r.enabled !== false && r.actions.some((a) => a.type === 'fileinto' && a.folder === unknown),
          );
          return c.json({ error: `No folder named "${unknown}"`, code: 'unknown_folder', index }, 400);
        }
      }
      // Stored legacy `delete` rules read back through the Trash folder.
      const trashFolder = await trashOf(row);
      const forwards = await forwardGate(c, row, body.currentPassword);
      try {
        const answer = await sieve.run(row, (session) =>
          storeManaged(session, {
            // the reply belongs to the Répondeur page: kept as it is on the server
            update: (current) => ({ rules, vacation: current.vacation }),
            trashFolder,
            activate: body.activate !== false,
            // a script edited by hand is never overwritten from here (409 plimail_edited)
            overwrite: false,
            replaceActive: body.replaceActive === true,
            revision: body.revision,
            gate: forwards.gate,
          }),
        );
        if (answer.status === 200) await forwards.done('sieve.saveFilters');
        return c.json(answer.body as never, answer.status);
      } catch (err) {
        return failure(c, err, row.id);
      }
    },
    {
      onInvalid: (c, part) =>
        early(c, true) ??
        (part === 'body'
          ? c.json({ error: 'Filters must be a list', code: 'invalid_rule' }, 400)
          : c.json({ error: `Invalid ${part}` }, 400)),
    },
  );
}
