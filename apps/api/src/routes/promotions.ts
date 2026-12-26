// The Promotions folder (specs/api/promotions.md). Contract: packages/contract/src/api/promotions.ts. Every id is looked up
// among the accounts and messages of the session's user in mail/promotions.ts.
import { promotionsRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import { MailRuntime } from '../mail/context.ts';
import { MailOps } from '../mail/engine.ts';
import { systemOutbound } from '../mail/outbound.ts';
import {
  fileRecent,
  forgetSender,
  notPromotion,
  promotionSenders,
  promotionsState,
  putBack,
  recentPromotions,
  setPromotionsMode,
  trialPromotions,
  undoNotPromotion,
} from '../mail/promotions.ts';
import type { Api, RouteModule } from '../route.ts';

type Route = (typeof promotionsRoutes)[number];
const route = <I extends Route['id']>(id: I) =>
  promotionsRoutes.find((r) => r.id === id) as Extract<Route, { id: I }>;

/** Requests a minute, per person: each writes to the mail server, or reads 30 days of mail. */
export const PROMOTION_LIMITS = { mode: 20, batch: 60, recent: 30, correct: 120 } as const;

type Refused = { status: 404 | 409 | 502; error: string; code?: string | undefined };
const refused = (r: object): r is Refused => 'status' in r;

export function registerPromotionRoutes(runtime = new MailRuntime()): RouteModule {
  return (api: Api) => {
    const ctx = {
      db: api.deps.db,
      ops: new MailOps(api.deps.engine, api.deps.log),
      log: api.deps.log,
      notify: (userId: string, event: Parameters<typeof api.deps.hub.send>[1]) =>
        void api.deps.hub.send(userId, event),
      listen: () => () => {},
      runtime,
      outbound: systemOutbound(),
    };

    // biome-ignore lint/suspicious/noExplicitAny: the contract checks each answer against its status.
    const refuse = (c: Context<AppEnv>, r: Refused): any =>
      c.json(r.code ? { error: r.error, code: r.code } : { error: r.error }, r.status);

    function overBudget(c: Context<AppEnv>, kind: keyof typeof PROMOTION_LIMITS) {
      const rate = api.deps.mailAccounts.rateLimiter.consume(
        `promotions-${kind}:${c.get('userId')}`,
        PROMOTION_LIMITS[kind],
        60_000,
      );
      if (!rate.limited) return null;
      c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
      return c.json({ error: 'Too many requests, try again in a minute' }, 429);
    }

    api.route(route('promotions.state'), async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await promotionsState(ctx, c.get('userId')), 200);
    });

    api.route(route('promotions.setMode'), async (c, { params, body }) => {
      const limited = overBudget(c, 'mode');
      if (limited) return limited;
      const res = await setPromotionsMode(ctx, c.get('userId'), params.accountId, body.mode);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.recent'), async (c, { params }) => {
      const limited = overBudget(c, 'recent');
      if (limited) return limited;
      const res = await recentPromotions(ctx, c.get('userId'), params.accountId);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.fileRecent'), async (c, { params }) => {
      const limited = overBudget(c, 'batch');
      if (limited) return limited;
      const res = await fileRecent(ctx, c.get('userId'), params.accountId);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.trial'), async (c, { params }) => {
      const res = await trialPromotions(ctx, c.get('userId'), params.accountId);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.putBack'), async (c, { params }) => {
      const limited = overBudget(c, 'batch');
      if (limited) return limited;
      const res = await putBack(ctx, c.get('userId'), params.accountId);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.notPromotion'), async (c, { params }) => {
      const limited = overBudget(c, 'correct');
      if (limited) return limited;
      const res = await notPromotion(ctx, c.get('userId'), params.id);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.undoNotPromotion'), async (c, { params, body }) => {
      const limited = overBudget(c, 'correct');
      if (limited) return limited;
      const res = await undoNotPromotion(ctx, c.get('userId'), params.id, body.refile);
      return refused(res) ? refuse(c, res) : c.json(res, 200);
    });

    api.route(route('promotions.senders'), async (c) =>
      c.json({ senders: await promotionSenders(ctx, c.get('userId')) }, 200),
    );

    api.route(route('promotions.forgetSender'), async (c, { params }) =>
      (await forgetSender(ctx, c.get('userId'), params.address))
        ? c.json({ ok: true as const }, 200)
        : c.json({ error: 'Sender not found' }, 404),
    );
  };
}
