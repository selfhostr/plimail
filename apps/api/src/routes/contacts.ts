// /api/contacts (specs/api/contacts.md). The CardDAV server shares contacts/store.ts and lives in dav/.
import { createHash } from 'node:crypto';
import { decodePhoto } from '@plimail/calendar';
import { contactsRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { z } from 'zod';
import { GravatarProxy } from '../contacts/gravatar.ts';
import {
  type ContactFields,
  createContact,
  deleteContact,
  findCreated,
  getContact,
  isUidConflict,
  isUniqueViolation,
  listContacts,
  photoDataFor,
  primaryOf,
  updateContact,
} from '../contacts/store.ts';
import { contentOf, createKeyOf, createOnce, createRefusal, uidOf } from '../create/keys.ts';
import type { AppEnv } from '../env.ts';
import type { InputPart, RouteModule } from '../route.ts';

const [list, photo, gravatar, get, create, update, remove] = contactsRoutes;

// The image routes answer 400, 404, 500 and 502 with an empty body; the contract documents the image
// only, so the registered copy documents the empty answers too (not JSON, never checked against a shape).
const Empty = z.string();
const photoContract = { ...photo, responses: { ...photo.responses, 400: Empty, 404: Empty, 500: Empty } };
const gravatarContract = {
  ...gravatar,
  responses: { ...gravatar.responses, 400: Empty, 404: Empty, 429: Empty, 502: Empty },
};

const IMAGE_SAFETY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const empty = (c: Context<AppEnv>, status: 400 | 404 | 429 | 500 | 502) => c.body(null, status);

/** Gravatar fetches (cache misses) one user may start in a minute. */
export const GRAVATAR_FETCHES_PER_MINUTE = 120;

const image = (c: Context<AppEnv>, type: string, bytes: Buffer, etag?: string) => {
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Cache-Control': 'private, max-age=86400',
    ...IMAGE_SAFETY_HEADERS,
  };
  if (etag) headers.ETag = etag;
  return c.body(new Uint8Array(bytes), 200, headers);
};

const notFound = (c: Context<AppEnv>) => c.json({ error: 'Contact not found' }, 404);

/** `emails must be an array` and friends, as the old route worded them. */
function invalidBody(c: Context<AppEnv>, part: InputPart, error: z.ZodError) {
  const issue = error.issues[0];
  const field = issue?.path[0];
  if (part === 'body' && (field === 'emails' || field === 'phones') && issue?.path.length === 1) {
    return c.json({ error: `${field} must be an array` }, 400);
  }
  const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  return c.json({ error: `Invalid ${part}: ${where}${issue?.message ?? ''}` }, 400);
}

/**
 * The contact fields of a validated body. The schema strips the keys it does not know from each email
 * and phone, while the spec keeps them, so the arrays are taken from the raw JSON.
 */
async function fieldsOf(c: Context<AppEnv>, body: z.output<typeof create.body>): Promise<ContactFields> {
  const raw = (await c.req.json().catch(() => ({}))) as { emails?: unknown; phones?: unknown };
  const out: ContactFields = {
    displayName: body.displayName,
    firstName: body.firstName,
    lastName: body.lastName,
    organization: body.organization,
    notes: body.notes,
  };
  if (body.emails !== undefined) out.emails = Array.isArray(raw.emails) ? raw.emails : body.emails;
  if (body.phones !== undefined) out.phones = Array.isArray(raw.phones) ? raw.phones : body.phones;
  return out;
}

export const registerContactsRoutes: RouteModule = (api) => {
  const { deps } = api;
  const gravatarProxy = new GravatarProxy((url, init) => deps.calendar.fetchPublic(url, init));
  const log = (c: Context<AppEnv>, err: unknown, msg: string) => c.get('deps').log.error({ err }, msg);

  api.route(list, async (c, { query }) => {
    // `String` of a repeated key is `1,2`, which parses as 1, as in the old route.
    const limit = Math.min(Number.parseInt(String(query.limit ?? ''), 10) || 50, 500);
    const offset = Math.max(0, Number.parseInt(String(query.offset ?? ''), 10) || 0);
    const isAuto = query.is_auto === 'true' ? true : query.is_auto === 'false' ? false : null;
    try {
      const out = await listContacts(deps.db, c.get('userId'), { q: query.q, limit, offset, isAuto });
      return c.json(out);
    } catch (err) {
      log(c, err, 'contacts list failed');
      return c.json({ error: 'Failed to fetch contacts' }, 500);
    }
  });

  // Declared before /:id so `photo` and `gravatar` are not read as ids.
  api.route(
    photoContract,
    async (c, { query }) => {
      try {
        if (!query.email) return empty(c, 400);
        const data = await photoDataFor(deps.db, c.get('userId'), query.email);
        if (!data) return empty(c, 404);
        const photoOf = decodePhoto(data);
        if (!photoOf) return empty(c, 404);
        const etag = `W/"${createHash('sha1').update(`${photoOf.type}\0`).update(photoOf.bytes).digest('base64url')}"`;
        return image(c, photoOf.type, photoOf.bytes, etag);
      } catch (err) {
        log(c, err, 'contact photo failed');
        return empty(c, 500);
      }
    },
    { onInvalid: (c) => empty(c, 400) },
  );

  api.route(
    gravatarContract,
    async (c, { query }) => {
      let resetMs = 0;
      const out = await gravatarProxy.lookup(query.email, () => {
        const rate = deps.mailAccounts.rateLimiter.consume(
          `gravatar:${c.get('userId')}`,
          GRAVATAR_FETCHES_PER_MINUTE,
          60_000,
        );
        resetMs = rate.resetMs;
        return !rate.limited;
      });
      if (out.status === 429) c.header('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
      return out.status === 200 ? image(c, out.type, out.bytes) : empty(c, out.status);
    },
    { onInvalid: (c) => empty(c, 400) },
  );

  api.route(get, async (c, { params }) => {
    try {
      const row = await getContact(deps.db, c.get('userId'), params.id);
      return row ? c.json(row) : notFound(c);
    } catch (err) {
      log(c, err, 'contact get failed');
      return c.json({ error: 'Failed to fetch contact' }, 500);
    }
  });

  api.route(
    create,
    async (c, { body }) => {
      const fields = await fieldsOf(c, body);
      // Trimmed, as stored: an address made only of spaces is no address.
      if (!fields.displayName && !primaryOf(fields.emails)) {
        return c.json({ error: 'A name or email address is required' }, 400);
      }
      const key = createKeyOf(c);
      if (key instanceof Response) return key;
      const userId = c.get('userId');
      try {
        if (!key) return c.json(await createContact(deps.db, userId, fields), 201);
        const { encryptionKey } = deps.config;
        const uid = uidOf(encryptionKey, userId, key);
        const made = await createOnce(
          deps.db,
          { userId, key, kind: 'contact', uid, place: null, content: contentOf(encryptionKey, fields) },
          {
            find: async (u, id) => (await findCreated(deps.db, userId, u, id))?.id ?? null,
            look: async () => null,
            create: async (u) => (await createContact(deps.db, userId, fields, u)).id,
            taken: isUidConflict,
            refused: isUniqueViolation,
          },
        );
        if (!made.made) return c.json(createRefusal(made), 409);
        const row = await findCreated(deps.db, userId, uid, made.id);
        return row ? c.json(row, 201) : c.json(createRefusal({ made: false, code: 'create_gone' }), 409);
      } catch (err) {
        if (isUniqueViolation(err)) {
          return c.json({ error: 'A contact with that email already exists' }, 409);
        }
        log(c, err, 'contact create failed');
        return c.json({ error: 'Failed to create contact' }, 500);
      }
    },
    { onInvalid: invalidBody },
  );

  api.route(
    update,
    async (c, { params, body }) => {
      try {
        const row = await updateContact(deps.db, c.get('userId'), params.id, await fieldsOf(c, body));
        return row ? c.json(row) : notFound(c);
      } catch (err) {
        if (isUniqueViolation(err)) {
          return c.json({ error: 'A contact with that email already exists' }, 409);
        }
        log(c, err, 'contact update failed');
        return c.json({ error: 'Failed to update contact' }, 500);
      }
    },
    { onInvalid: invalidBody },
  );

  api.route(remove, async (c, { params }) => {
    try {
      return (await deleteContact(deps.db, c.get('userId'), params.id))
        ? c.json({ ok: true as const })
        : notFound(c);
    } catch (err) {
      log(c, err, 'contact delete failed');
      return c.json({ error: 'Failed to delete contact' }, 500);
    }
  });
};
