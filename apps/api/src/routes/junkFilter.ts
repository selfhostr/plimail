// Settings > Junk filter: on or off, the threshold, what it learned, its journal, and whether it moved a message
// (specs/api/junk-filter.md). Contract: packages/contract/src/api/junk-filter.ts. The filter runs in the engine's
// INBOX sync (packages/imap/src/antispam); these routes only read and write its tables, never IMAP.
import { JUNK_THRESHOLD_MAX, JUNK_THRESHOLD_MIN, junkFilterRoutes } from '@plimail/contract';
import type { Database, SpamTables } from '@plimail/core';
import { createSpamStore, learnFromFolders, MIN_EXAMPLES, modelSummary } from '@plimail/imap';
import type { Api } from '../route.ts';

const [getSettings, updateSettings, learn, forget, log, verdict] = junkFilterRoutes;

/** The settings as the routes answer them. */
async function settingsOf(db: Database, userId: string) {
  const [settings, model] = await Promise.all([
    createSpamStore(db).settings(userId),
    modelSummary(db, userId),
  ]);
  return {
    enabled: settings.enabled,
    threshold: clampThreshold(settings.threshold),
    model: {
      spamExamples: model.spamExamples,
      hamExamples: model.hamExamples,
      minExamples: MIN_EXAMPLES,
      learned: model.spamExamples >= MIN_EXAMPLES && model.hamExamples >= MIN_EXAMPLES,
      lastLearnedAt: model.lastLearnedAt?.toISOString() ?? null,
    },
  };
}

// REAL holds 0.95 as 0.949999988...: answer the two decimals the user chose.
const clampThreshold = (n: number) =>
  Math.min(JUNK_THRESHOLD_MAX, Math.max(JUNK_THRESHOLD_MIN, Math.round(n * 100) / 100));

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

export function registerJunkFilterRoutes(api: Api): void {
  const { db } = api.deps;
  const store = createSpamStore(db);
  const t = () => db.withTables<SpamTables>();
  /** Users with a learnFromFolders under way. */
  const learning = new Set<string>();

  api.route(getSettings, async (c) => c.json(await settingsOf(db, c.get('userId')), 200));

  api.route(
    updateSettings,
    async (c, { body }) => {
      const userId = c.get('userId');
      const patch: { enabled?: boolean; threshold?: number } = {};
      if (body.enabled !== undefined) patch.enabled = body.enabled;
      if (body.threshold !== undefined) patch.threshold = body.threshold;
      await store.saveSettings(userId, patch);
      return c.json(await settingsOf(db, userId), 200);
    },
    { onInvalid: (c) => c.json({ error: 'Invalid junk filter settings' }, 400) },
  );

  api.route(learn, async (c) => {
    const userId = c.get('userId');
    if (learning.has(userId)) return c.json({ error: 'Already learning' }, 409);
    learning.add(userId);
    try {
      const added = await learnFromFolders(db, userId);
      const { model } = await settingsOf(db, userId);
      return c.json({ added, model }, 200);
    } finally {
      learning.delete(userId);
    }
  });

  api.route(forget, async (c) => {
    const userId = c.get('userId');
    await store.forget(userId);
    return c.json(await settingsOf(db, userId), 200);
  });

  api.route(
    log,
    async (c, { query }) => {
      const rows = await t()
        .selectFrom('spam_log')
        .selectAll()
        .where('user_id', '=', c.get('userId'))
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit ?? 50)
        .execute();
      const entries = rows.map((r) => ({
        id: String(r.id),
        at: new Date(r.created_at).toISOString(),
        accountId: r.account_id,
        messageId: r.message_row_id,
        fromEmail: r.from_email,
        subject: r.subject,
        score: Math.round(Number(r.score) * 1000) / 1000,
        outcome: r.outcome,
        folder: r.folder,
        overturnedAt: iso(r.overturned_at),
      }));
      return c.json({ entries }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'Invalid limit' }, 400) },
  );

  api.route(
    verdict,
    async (c, { params }) => {
      const userId = c.get('userId');
      const row = await db
        .selectFrom('messages as m')
        .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
        .select(['m.id', 'm.account_id', 'm.message_id'])
        .where('m.id', '=', params.id.toLowerCase())
        .where('a.user_id', '=', userId)
        .where('m.is_deleted', '=', false)
        .executeTakeFirst();
      if (!row) return c.json({ error: 'Message not found' }, 404);
      const entry = await t()
        .selectFrom('spam_log')
        .select(['score', 'created_at'])
        .where('user_id', '=', userId)
        .where('outcome', '=', 'moved')
        .where('overturned_at', 'is', null)
        .where((eb) =>
          row.message_id
            ? eb.or([
                eb('message_row_id', '=', row.id),
                eb.and([eb('account_id', '=', row.account_id), eb('message_id', '=', row.message_id)]),
              ])
            : eb('message_row_id', '=', row.id),
        )
        .orderBy('created_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      return c.json(
        {
          autoJunk: entry
            ? {
                score: Math.round(Number(entry.score) * 1000) / 1000,
                at: new Date(entry.created_at).toISOString(),
              }
            : null,
        },
        200,
      );
    },
    { onInvalid: (c) => c.json({ error: 'Invalid message id' }, 400) },
  );
}
