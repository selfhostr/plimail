// Labels: specs/api/labels.md. Contract: packages/contract/src/api/labels.ts. A label is an entry of the
// user's `preferences.mailLabels`, carried on a message as an IMAP keyword (see labels/apply.ts).
import { labelsRoutes } from '@plimail/contract';
import { applyLabels, flagsOf } from '../labels/apply.ts';
import { createLabel, deleteLabel, labelIdsOf, listLabels, updateLabel } from '../labels/store.ts';
import { EngineUnsupportedError, MailOps } from '../mail/engine.ts';
import type { Api } from '../route.ts';
import { UUID_RE } from './helpers.ts';

const [list, create, update, remove, apply] = labelsRoutes;

const NOT_FOUND = 'Label not found';

export function registerLabelRoutes(api: Api): void {
  const { db, log, hub } = api.deps;
  const ops = new MailOps(api.deps.engine, log);

  api.route(list, async (c) => c.json({ labels: await listLabels(db, c.get('userId')) }, 200));

  api.route(
    create,
    async (c, { body }) => {
      const out = await createLabel(db, c.get('userId'), body.name, body.color);
      if ('label' in out) return c.json({ label: out.label }, 201);
      return c.json(
        {
          error:
            out.error === 'limit'
              ? 'You can keep at most 100 labels'
              : 'A label with this name already exists',
        },
        out.error === 'limit' ? 400 : 409,
      );
    },
    { onInvalid: (c) => c.json({ error: 'Invalid label' }, 400) },
  );

  api.route(
    update,
    async (c, { params, body }) => {
      if (!UUID_RE.test(params.id)) return c.json({ error: NOT_FOUND }, 404);
      const out = await updateLabel(db, c.get('userId'), params.id, body);
      if ('label' in out) return c.json({ label: out.label }, 200);
      return out.error === 'not_found'
        ? c.json({ error: NOT_FOUND }, 404)
        : c.json({ error: 'A label with this name already exists' }, 409);
    },
    { onInvalid: (c) => c.json({ error: 'Invalid label' }, 400) },
  );

  api.route(remove, async (c, { params }) => {
    if (!UUID_RE.test(params.id)) return c.json({ error: NOT_FOUND }, 404);
    return (await deleteLabel(db, c.get('userId'), params.id))
      ? c.json({ ok: true as const }, 200)
      : c.json({ error: NOT_FOUND }, 404);
  });

  api.route(
    apply,
    async (c, { body }) => {
      const userId = c.get('userId');
      const addIds = [...new Set(body.add ?? [])];
      const removeIds = [...new Set(body.remove ?? [])];
      if (addIds.some((id) => removeIds.includes(id))) {
        return c.json({ error: 'A label cannot be added and removed at once' }, 400);
      }
      const labels = await listLabels(db, userId);
      const mine = new Map(labels.map((l) => [l.id, l]));
      const add = addIds.map((id) => mine.get(id.toLowerCase()));
      const rem = removeIds.map((id) => mine.get(id.toLowerCase()));
      if ([...add, ...rem].some((l) => !l)) return c.json({ error: NOT_FOUND }, 404);
      try {
        const result = await applyLabels(db, ops, log, {
          userId,
          ids: [...new Set(body.ids)],
          add: add.filter((l) => l !== undefined),
          remove: rem.filter((l) => l !== undefined),
        });
        if (result.updated.length > 0) {
          const now = await flagsOf(db, result.updated);
          hub.send(userId, {
            type: 'message_flags',
            changes: result.updated.map((id) => ({ id, labels: labelIdsOf(labels, now.get(id) ?? []) })),
          });
        }
        return c.json(result, 200);
      } catch (err) {
        if (err instanceof EngineUnsupportedError) {
          return c.json({ error: 'Labels are not available on this server' }, 400);
        }
        throw err;
      }
    },
    { onInvalid: (c) => c.json({ error: 'Invalid request' }, 400) },
  );
}
