// The signature library: specs/api/signatures.md. Contract: packages/contract/src/api/signatures.ts.
import { signaturesRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import type { z } from 'zod';
import type { AppEnv } from '../env.ts';
import type { Api, InputPart } from '../route.ts';
import { sanitizeSignatureHtml } from '../signatureHtml.ts';
import type { SignatureEntry } from '../signatureStore.ts';

const [list, create, assign, update, remove] = signaturesRoutes;

const MAX_NAME = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NEEDS_NAME = 'A signature needs a name';
const NAME_TOO_LONG = `A signature name may be at most ${MAX_NAME} characters`;
const HTML_STRING = 'html must be a string';

/** Name as the library keeps it: trimmed, and neither blank nor too long. */
function checkName(name: string): { name: string } | { error: string } {
  const trimmed = name.trim();
  if (!trimmed) return { error: NEEDS_NAME };
  if (trimmed.length > MAX_NAME) return { error: NAME_TOO_LONG };
  return { name: trimmed };
}

/**
 * The body failed the schema: the old messages. The old library checked `name` before `html`, so a bad
 * name wins over a non-string html whichever the schema reported first.
 */
async function badWrite(c: Context<AppEnv>, part: InputPart, error: z.ZodError): Promise<Response> {
  const key = error.issues[0]?.path[0];
  const id = c.req.param('id');
  if (part === 'params' || (id !== undefined && !UUID.test(id))) {
    return c.json({ error: 'Signature not found' }, 404);
  }
  if (key === 'html') {
    const raw = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    if (typeof raw?.name === 'string') {
      const name = checkName(raw.name);
      if ('error' in name) return c.json({ error: name.error }, 400);
    }
  }
  return c.json({ error: key === 'html' ? HTML_STRING : NEEDS_NAME }, 400);
}

/** Ids that are not UUIDs answer 404 with the message of the first one, in the order account, alias, signature. */
function badAssignment(c: Context<AppEnv>, _part: InputPart, error: z.ZodError): Response {
  const keys = new Set(error.issues.map((i) => i.path[0]));
  const missing =
    keys.has('accountId') || keys.size === 0 ? 'Account' : keys.has('aliasId') ? 'Alias' : 'Signature';
  return c.json({ error: `${missing} not found` }, 404);
}

const reread = (e: SignatureEntry): SignatureEntry => ({ ...e, html: sanitizeSignatureHtml(e.html) });

export function registerSignatureRoutes(api: Api): void {
  const { log, signatures } = api.deps;

  function failed(c: Context<AppEnv>, err: unknown, verb: string): Response {
    log.error({ err }, `signature ${verb} failed`);
    return c.json({ error: `Failed to ${verb} signature` }, 500);
  }

  api.route(list, async (c) => {
    try {
      const entries = await signatures.list(c.get('userId'));
      return c.json(entries.map(reread), 200);
    } catch (err) {
      return failed(c, err, 'list');
    }
  });

  api.route(
    create,
    async (c, { body }) => {
      const name = checkName(body.name);
      if ('error' in name) return c.json({ error: name.error }, 400);
      try {
        const entry = await signatures.create(c.get('userId'), {
          name: name.name,
          html: sanitizeSignatureHtml(body.html ?? ''),
        });
        if (!entry) return c.json({ error: 'You can keep at most 100 signatures' }, 409);
        return c.json(entry, 201);
      } catch (err) {
        return failed(c, err, 'create');
      }
    },
    { onInvalid: badWrite },
  );

  // Declared before `/:id`, so `assignment` is not read as an id.
  api.route(
    assign,
    async (c, { body }) => {
      try {
        const result = await signatures.assign(c.get('userId'), {
          accountId: body.accountId,
          aliasId: body.aliasId ?? null,
          signatureId: body.signatureId ?? null,
        });
        if (!result.ok) {
          const what = { account: 'Account', alias: 'Alias', signature: 'Signature' }[result.missing];
          return c.json({ error: `${what} not found` }, 404);
        }
        return c.json(
          {
            accountId: body.accountId,
            aliasId: body.aliasId ?? null,
            signatureId: body.signatureId ?? null,
            signature: result.signature,
          },
          200,
        );
      } catch (err) {
        return failed(c, err, 'assign');
      }
    },
    { onInvalid: badAssignment },
  );

  api.route(
    update,
    async (c, { params, body }) => {
      // A non-UUID id is 404 before any body check, as the old library did.
      if (!UUID.test(params.id)) return c.json({ error: 'Signature not found' }, 404);
      if (body.name === undefined && body.html === undefined) {
        return c.json({ error: 'Nothing to update' }, 400);
      }
      const patch: { name?: string; html?: string } = {};
      if (body.name !== undefined) {
        const name = checkName(body.name);
        if ('error' in name) return c.json({ error: name.error }, 400);
        patch.name = name.name;
      }
      if (body.html !== undefined) patch.html = sanitizeSignatureHtml(body.html ?? '');
      try {
        const entry = await signatures.update(c.get('userId'), params.id, patch);
        if (!entry) return c.json({ error: 'Signature not found' }, 404);
        return c.json(entry, 200);
      } catch (err) {
        return failed(c, err, 'update');
      }
    },
    { onInvalid: badWrite },
  );

  api.route(remove, async (c, { params }) => {
    if (!UUID.test(params.id)) return c.json({ error: 'Signature not found' }, 404);
    try {
      if (!(await signatures.remove(c.get('userId'), params.id))) {
        return c.json({ error: 'Signature not found' }, 404);
      }
      return c.json({ ok: true as const }, 200);
    } catch (err) {
      return failed(c, err, 'delete');
    }
  });
}
