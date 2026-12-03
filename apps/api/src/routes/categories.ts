// Settings > Categories: the sources of social senders and Recategorize (specs/api/categories.md).
// Contract: packages/contract/src/api/categories.ts. The sources are rows of `category_list_sources`; the
// classifier and Recategorize are the engine's. Nothing here touches IMAP.
import {
  CategorySourceType,
  categoriesRoutes,
  MAX_CATEGORY_SOURCE_LABEL,
  MAX_CATEGORY_SOURCE_VALUE,
} from '@plimail/contract';
import type { Logger } from '@plimail/core';
import type { Context } from 'hono';
import {
  builtinSetNames,
  checkListUrl,
  createSourceStore,
  fetchDomainList,
  isBuiltinSet,
  isDomainOrAddress,
} from '../categories/sources.ts';
import type { AppEnv } from '../env.ts';
import type { Api, RouteModule } from '../route.ts';
import { UUID_RE } from './helpers.ts';

const [listSources, addSource, toggleSource, deleteSource, refreshSource, recategorize] = categoriesRoutes;

const SOURCE_NOT_FOUND = 'Source not found';
/** URL list fetches a user may start per minute (add of a URL source, refresh): the server fetches them. */
export const LIST_FETCHES_PER_MINUTE = 10;
/** URL sources a user may keep: each holds up to 512 KB of fetched domains. */
export const MAX_URL_SOURCES = 50;
const RECATEGORIZE_REFUSED = 'Account not found or categorization not enabled';

/** Work started after the answer (the first fetch of a URL list, Recategorize); awaitable in tests. */
export class CategoryTasks {
  private readonly pending = new Set<Promise<unknown>>();
  /** Accounts with a Recategorize under way. */
  readonly recategorizing = new Set<string>();

  run(log: Logger, what: string, task: () => Promise<unknown>): void {
    const p = Promise.resolve()
      .then(task)
      .catch((err: unknown) => log.warn({ err }, `${what} failed`))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
}

const fail = (c: Context<AppEnv>, status: 400 | 404 | 409 | 429, error: string) => c.json({ error }, status);

/** Unique violation of `(user_id, source_type, value)`, possible only when two adds race. */
const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === '23505';

export function categoryRoutes(tasks = new CategoryTasks()): RouteModule {
  return (api: Api) => {
    const { db, log, engine } = api.deps;
    const lists = api.deps.categoryLists;
    const store = createSourceStore(db);
    const limiter = api.deps.mailAccounts.rateLimiter;

    /** Counts one URL list fetch of the user; a 429 answer once the minute's budget is spent. */
    function fetchBudget(c: Context<AppEnv>, userId: string) {
      const rate = limiter.consume(`category-list:${userId}`, LIST_FETCHES_PER_MINUTE, 60_000);
      if (!rate.limited) return null;
      c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
      return fail(c, 429, 'Too many list fetches, try again in a minute');
    }

    /** Fetches a URL source's list and stores the outcome; the engine reads the domains again. */
    async function refresh(userId: string, id: string, url: string) {
      const { domains, error } = await fetchDomainList(lists, url);
      await store.storeFetch(id, domains, error);
      engine.invalidateCategories(userId);
      return { domains, error };
    }

    api.route(listSources, async (c) =>
      c.json({ sources: await store.list(c.get('userId')), builtinSets: builtinSetNames() }, 200),
    );

    api.route(
      addSource,
      async (c, { body }) => {
        const userId = c.get('userId');
        const type = CategorySourceType.safeParse(body.sourceType);
        if (!type.success) return fail(c, 400, 'Invalid sourceType');
        if (typeof body.value !== 'string' || body.value.trim() === '')
          return fail(c, 400, 'value is required');
        const value = body.value.trim().toLowerCase();
        if (value.length > MAX_CATEGORY_SOURCE_VALUE) return fail(c, 400, 'value is too long');
        if (type.data === 'manual' && !isDomainOrAddress(value)) {
          return fail(c, 400, 'Invalid domain or email address');
        }
        if (type.data === 'builtin' && !isBuiltinSet(value))
          return fail(c, 400, `Unknown built-in set: ${value}`);
        if (type.data === 'url') {
          const refused = await checkListUrl(value, lists.resolveHost);
          if (refused) return fail(c, 400, refused);
          if ((await store.countUrlSourcesBesides(userId, value)) >= MAX_URL_SOURCES) {
            return fail(c, 400, `Too many URL sources (max ${MAX_URL_SOURCES})`);
          }
        }
        let label: string | null = null;
        if (body.label !== undefined && body.label !== null) {
          if (typeof body.label !== 'string' || body.label.trim().length > MAX_CATEGORY_SOURCE_LABEL) {
            return fail(c, 400, 'Invalid label');
          }
          label = body.label.trim() || null;
        }

        if (type.data === 'url') {
          const limited = fetchBudget(c, userId);
          if (limited) return limited;
        }
        let source: Awaited<ReturnType<typeof store.add>>;
        try {
          source = await store.add(userId, type.data, value, label);
        } catch (err) {
          if (isUniqueViolation(err)) return fail(c, 409, 'This entry already exists');
          throw err;
        }
        engine.invalidateCategories(userId);
        if (type.data === 'url')
          tasks.run(log, 'category list fetch', () => refresh(userId, source.id, value));
        return c.json({ source }, 201);
      },
      { onInvalid: (c) => fail(c, 400, 'Invalid sourceType') },
    );

    api.route(
      toggleSource,
      async (c, { params, body }) => {
        const userId = c.get('userId');
        if (!UUID_RE.test(params.id)) return fail(c, 404, SOURCE_NOT_FOUND);
        const source = await store.setEnabled(userId, params.id, body.enabled);
        if (!source) return fail(c, 404, SOURCE_NOT_FOUND);
        engine.invalidateCategories(userId);
        return c.json({ source }, 200);
      },
      { onInvalid: (c) => fail(c, 400, 'enabled must be boolean') },
    );

    api.route(deleteSource, async (c, { params }) => {
      const userId = c.get('userId');
      if (!UUID_RE.test(params.id) || !(await store.remove(userId, params.id))) {
        return fail(c, 404, SOURCE_NOT_FOUND);
      }
      engine.invalidateCategories(userId);
      return c.json({ ok: true as const }, 200);
    });

    api.route(refreshSource, async (c, { params }) => {
      const userId = c.get('userId');
      const source = UUID_RE.test(params.id) ? await store.find(userId, params.id) : undefined;
      if (!source) return fail(c, 404, SOURCE_NOT_FOUND);
      if (source.source_type !== 'url') return fail(c, 400, 'Only URL sources can be refreshed');
      const limited = fetchBudget(c, userId);
      if (limited) return limited;
      const { domains, error } = await refresh(userId, source.id, source.value);
      return c.json({ ok: true as const, domainCount: domains.length, error }, 200);
    });

    api.route(recategorize, async (c, { params }) => {
      const userId = c.get('userId');
      const { accountId } = params;
      if (!UUID_RE.test(accountId) || !(await store.canRecategorize(userId, accountId))) {
        return fail(c, 404, RECATEGORIZE_REFUSED);
      }
      // Large inboxes take a while: the answer does not wait. A second click joins the run under way.
      if (!tasks.recategorizing.has(accountId)) {
        tasks.recategorizing.add(accountId);
        tasks.run(log, 'recategorize', async () => {
          try {
            const examined = await engine.recategorize(accountId);
            if (examined === null)
              log.info({ accountId }, 'recategorize: categorization is off, nothing done');
            else log.info({ accountId, examined }, 'recategorize done');
          } finally {
            tasks.recategorizing.delete(accountId);
          }
        });
      }
      return c.json({ ok: true as const }, 202);
    });
  };
}
