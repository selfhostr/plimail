// Registers a route from its RouteContract (packages/contract/src/route.ts): guard from `auth`,
// refusal of U+0000 anywhere in the input (Postgres cannot store it), zod validation of params, query and body
// (400 `{ error }`), and optionally a check of the response against the documented schema (tests). Each domain
// registers its routes from `routes/<domain>.ts`.
import { BinaryBody, type RouteContract } from '@plimail/contract';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { apiTokenGate, apiTokenInputRefusal } from './auth/apiTokenAllowlist.ts';
import type { AppDeps, AppEnv } from './env.ts';
import { requireAdmin, requireAuth } from './guards.ts';
import { jmapWriteRefusal } from './mail/jmapWriteGate.ts';

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;

export type RouteInput<C extends RouteContract> = {
  params: Out<C['params']>;
  query: Out<C['query']>;
  body: Out<C['body']>;
};

export type InputPart = 'params' | 'query' | 'body';

export type RouteOptions = {
  /** `admin` replaces the session guard with the admin guard (re-reads `users.is_admin`). */
  guard?: 'admin';
  /** The handler reads the body itself (raw upload, non-JSON). `body` in the input is then undefined. */
  rawBody?: boolean;
  /** Builds the 400 answer when the spec wants a specific message. Default: `{ error: "Invalid <part>: ..." }`. */
  onInvalid?: (c: Context<AppEnv>, part: InputPart, error: z.ZodError) => Response | Promise<Response>;
};

export type RouteHandler<C extends RouteContract> = (
  c: Context<AppEnv>,
  input: RouteInput<C>,
) => Response | Promise<Response>;

/** What a domain's `routes/<domain>.ts` receives. */
export type Api = {
  deps: AppDeps;
  route<const C extends RouteContract>(contract: C, handler: RouteHandler<C>, opts?: RouteOptions): void;
  /**
   * The handler registered for `contract`, without its guards nor its validation: what
   * routes/adminAccounts.ts runs as another user, so that both share one logic, one queue and one cache.
   */
  handler<const C extends RouteContract>(contract: C): RouteHandler<C>;
};

/** A domain module: `export function registerFooRoutes(api: Api) { api.route(...) }`. */
export type RouteModule = (api: Api) => void;

export class InvalidResponseError extends Error {
  override name = 'InvalidResponseError';
}

const WITH_BODY = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function describe(part: InputPart, error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return `Invalid ${part}`;
  const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
  return `Invalid ${part}: ${where}${issue.message}`;
}

/** Query as Express parsed it: a repeated key becomes an array, a single one a string. */
function readQuery(c: Context): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, values] of Object.entries(c.req.queries())) {
    out[k] = values.length === 1 ? (values[0] as string) : values;
  }
  return out;
}

class BadJson extends Error {}

/**
 * Where the first U+0000 sits in a request part (a string, or an object key, at any depth), or null.
 * Postgres refuses NUL in text and jsonb, so a value holding one would fail as a 500 deep in a handler;
 * it is refused as a 400 up front instead. Walks with its own stack: a deeply nested body cannot overflow.
 */
export function nulPath(value: unknown): PropertyKey[] | null {
  type Step = { key: PropertyKey; up: Step | null };
  const at = (step: Step | null): PropertyKey[] => {
    const path: PropertyKey[] = [];
    for (let s = step; s; s = s.up) path.push(s.key);
    return path.reverse();
  };
  const stack: [unknown, Step | null][] = [[value, null]];
  while (stack.length) {
    const [v, step] = stack.pop() as [unknown, Step | null];
    if (typeof v === 'string') {
      if (v.includes('\u0000')) return at(step);
    } else if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push([v[i], { key: i, up: step }]);
    } else if (v && typeof v === 'object' && !(v instanceof Uint8Array)) {
      const entries = Object.entries(v);
      for (const [k] of entries) if (k.includes('\u0000')) return at({ key: k, up: step });
      for (let i = entries.length - 1; i >= 0; i--) {
        const [k, child] = entries[i] as [string, unknown];
        stack.push([child, { key: k, up: step }]);
      }
    }
  }
  return null;
}

/** The refusal of a NUL as a zod error, so a route's own `onInvalid` shapes the 400 as for any bad input. */
function nulError(path: PropertyKey[]): z.ZodError {
  return new z.ZodError([{ code: 'custom', path, message: 'NUL character not allowed', input: undefined }]);
}

/** Like express.json(): a JSON body is parsed, anything else (or nothing) reads as `{}`. */
async function readJsonBody(c: Context): Promise<unknown> {
  if (!WITH_BODY.has(c.req.method)) return undefined;
  const type = c.req.header('content-type') ?? '';
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(type)) return {};
  const text = await c.req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BadJson();
  }
}

export type CreateApiOptions = {
  /** Check each JSON response against `contract.responses[status]`; a mismatch throws (tests only). */
  validateResponses?: boolean;
};

export function createApi(app: Hono<AppEnv>, deps: AppDeps, opts: CreateApiOptions = {}): Api {
  const seen = new Map<string, string>();
  const handlers = new Map<string, unknown>();
  return {
    deps,
    handler<const C extends RouteContract>(contract: C) {
      const found = handlers.get(contract.id);
      if (!found) throw new Error(`route ${contract.id} is not registered`);
      return found as RouteHandler<C>;
    },
    route(contract, handler, ropts = {}) {
      const key = `${contract.method} ${contract.path}`;
      const other = seen.get(key) ?? [...seen.values()].find((id) => id === contract.id);
      if (other) throw new Error(`route ${contract.id} (${key}) is registered twice (${other})`);
      seen.set(key, contract.id);
      handlers.set(contract.id, handler);

      // An API token reaches only the routes of its allowlist, whatever their own guard.
      const guards: MiddlewareHandler<AppEnv>[] = [apiTokenGate(contract.id)];
      if (ropts.guard === 'admin') guards.push(requireAdmin);
      else if (contract.auth === 'session') guards.push(requireAuth);

      const invalid = (c: Context<AppEnv>, part: InputPart, error: z.ZodError) =>
        ropts.onInvalid ? ropts.onInvalid(c, part, error) : c.json({ error: describe(part, error) }, 400);

      const run = async (c: Context<AppEnv>): Promise<Response> => {
        const raw: Record<InputPart, unknown> = {
          params: c.req.param(),
          query: readQuery(c),
          body: undefined,
        };
        if (!ropts.rawBody) {
          try {
            raw.body = await readJsonBody(c);
          } catch (err) {
            if (err instanceof BadJson) return c.json({ error: 'Invalid JSON body' }, 400);
            throw err;
          }
        }
        const input: Record<InputPart, unknown> = { params: undefined, query: undefined, body: undefined };
        for (const part of ['params', 'query', 'body'] as const) {
          const schema = contract[part];
          if (!schema || (part === 'body' && ropts.rawBody)) {
            input[part] = part === 'body' ? raw.body : raw[part];
            continue;
          }
          const parsed = schema.safeParse(raw[part]);
          if (!parsed.success) return invalid(c, part, parsed.error);
          input[part] = parsed.data;
        }
        // What the schemas let through must hold no NUL either (a schema that refuses control characters
        // keeps its own message). A raw JSON body is checked too; an upload is bytes and is left alone.
        const checked = { ...raw };
        if (ropts.rawBody && contract.body !== BinaryBody) {
          checked.body = await readJsonBody(c).catch(() => undefined);
        }
        for (const part of ['params', 'query', 'body'] as const) {
          const path = nulPath(checked[part]);
          if (path) return invalid(c, part, nulError(path));
        }
        // A raw-body route reads its body itself: a token's request is checked on the JSON it holds all the same.
        const refused = await apiTokenInputRefusal(c, contract.id, () =>
          ropts.rawBody ? readJsonBody(c).catch(() => undefined) : Promise.resolve(input.body),
        );
        if (refused) return refused;
        // A write to the mailbox of a JMAP account (read-only for now) is refused before the handler acts.
        const readOnly = await jmapWriteRefusal(deps.db, c.get('userId'), contract.id, input);
        if (readOnly) return c.json(readOnly, 400);
        const res = await handler(c, input as RouteInput<typeof contract>);
        return opts.validateResponses ? checkResponse(contract, res) : res;
      };

      // Same method and path, in order: the guard calls next() into the handler.
      for (const guard of guards) app.on(contract.method, contract.path, guard);
      app.on(contract.method, contract.path, run);
    },
  };
}

/**
 * Checks the answer against the contract and returns an equal one to send. It reads the body and builds a
 * new Response rather than using `res.clone()`: on Node 22 (undici 6) a clone registers the original with a
 * finalizer that cancels its stream once the original is garbage collected, and Hono rebuilds the answer
 * around that stream and drops the original, so a later GC made the body unreadable ("Body has already
 * been read").
 */
async function checkResponse(contract: RouteContract, res: Response): Promise<Response> {
  const schema = contract.responses[res.status];
  if (!schema) {
    throw new InvalidResponseError(`${contract.id}: status ${res.status} is not documented`);
  }
  const type = res.headers.get('content-type') ?? '';
  // NDJSON (a restore's progress lines) is one JSON value per line, not one body to check.
  if (!type.includes('json') || type.includes('ndjson')) return res;
  const text = await res.text();
  const parsed = schema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new InvalidResponseError(
      `${contract.id}: ${res.status} body does not match: ${parsed.error.message}`,
    );
  }
  return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
}
