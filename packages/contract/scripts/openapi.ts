// Writes packages/contract/openapi.json from the routes of this package, for the generated mobile clients
// (Swift, Kotlin), and packages/contract/ws.schema.json for the messages of the `/ws` WebSocket, which
// OpenAPI cannot attach to an operation. The contract stays the source of truth: nothing here changes a
// route. `--check` exits 1 when a committed file is not what the contract gives today (CI runs it).
import { readFileSync, writeFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  type CreateDocumentOptions,
  createDocument,
  type ZodOpenApiOperationObject,
  type ZodOpenApiPathsObject,
  type ZodOpenApiResponseObject,
} from 'zod-openapi';
import * as contract from '../src/index.ts';
import type { RouteContract } from '../src/route.ts';

const OUT = fileURLToPath(new URL('../openapi.json', import.meta.url));
const WS_OUT = fileURLToPath(new URL('../ws.schema.json', import.meta.url));
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** Locale-independent order, so `openapi:check` gives the same answer on every machine. */
const byName = ([a]: [string, unknown], [b]: [string, unknown]) => a.localeCompare(b, 'en');

/**
 * Route groups left out of the spec. `davRoutes` is CardDAV for DAV clients (PROPFIND, REPORT...), which
 * OpenAPI 3.1 cannot describe. `v11EmptyRoutes` only keeps the current web app working while V1.1 features
 * are missing (an empty list or `not_available`): a native app has no use for them.
 */
const EXCLUDED_GROUPS = new Set(['davRoutes', 'v11EmptyRoutes']);

const isRouteList = (v: unknown): v is readonly RouteContract[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((r) => typeof r === 'object' && r && 'id' in r && 'method' in r);

const isEmpty = (s: z.ZodType) => s instanceof z.ZodUndefined || s instanceof z.ZodVoid;
// `BinaryBody` and the one inline `z.instanceof(Uint8Array)`: the only custom schemas of the contract.
const isBinary = (s: z.ZodType) => s instanceof z.ZodCustom;

/**
 * Every exported schema with a type-like name becomes a component, so clients get named models; those no
 * route reaches are pruned afterwards. `ws` picks the `/ws` messages (`Ws*`) instead of the HTTP ones.
 */
function namedSchemas(ws: boolean): Record<string, z.ZodType> {
  const seen = new Set<z.ZodType>();
  const out: Record<string, z.ZodType> = {};
  for (const [name, value] of Object.entries(contract).sort(byName)) {
    if (!(value instanceof z.ZodType) || !/^[A-Z]/.test(name)) continue;
    if (name.startsWith('Ws') !== ws) continue;
    if (seen.has(value) || isEmpty(value) || value instanceof z.ZodCustom) continue;
    seen.add(value);
    out[name] = value;
  }
  return out;
}

/** Bytes, or text or bytes (the `.ics` feed): either way a client reads the body as a byte stream. */
const isBinaryBody = (s: z.ZodType): boolean =>
  isBinary(s) || (s instanceof z.ZodUnion && (s.options as z.ZodType[]).some(isBinary));

function content(schema: z.ZodType) {
  if (isBinaryBody(schema))
    return { 'application/octet-stream': { schema: z.string().meta({ format: 'binary' }) } };
  return { 'application/json': { schema } };
}

/**
 * A signed-in route takes the session cookie, and under `/api` a device token instead
 * (`Authorization: Bearer plmd_...`, the native apps; specs/api/auth.md#device-tokens).
 */
function security(route: RouteContract): Record<string, string[]>[] {
  if (route.auth !== 'session') return [];
  return route.path.startsWith('/api/') ? [{ session: [] }, { bearer: [] }] : [{ session: [] }];
}

/** Fails on a `:name` of the path that `params` does not declare: generators refuse such a spec. */
function checkPathParams(route: RouteContract) {
  const declared = new Set(Object.keys((route.params as z.ZodObject | undefined)?.shape ?? {}));
  for (const [, name] of route.path.matchAll(/:([A-Za-z0-9_]+)/g))
    if (!declared.has(name as string))
      throw new Error(`${route.id}: path parameter :${name} is not declared in \`params\``);
}

/**
 * `Retry-After` of a 429: the routes with a budget send it (seconds until it is back), the others may not.
 * Described once here rather than on every route.
 */
const RETRY_AFTER = z.object({
  'Retry-After': z
    .int()
    .nonnegative()
    .optional()
    .meta({ description: 'Seconds to wait before trying again, when the server knows it.' }),
});

/** Signed-in routes under `/api` may answer `503 server_busy` (see ServerBusyBody): written here for all of them. */
const maybeBusy = (route: RouteContract) => route.auth === 'session' && route.path.startsWith('/api/');

/** The component name of each exported schema, to point the stream events at them. */
const NAMES = new Map(Object.entries(namedSchemas(false)).map(([name, schema]) => [schema, name]));

/**
 * The `text/event-stream` media type of a streaming 200. OpenAPI 3.1 has no way to type the events, so the
 * body is a string and `x-sse-events` names, for each `event:`, the component its `data` (JSON) decodes to.
 * The components are thereby kept in the document, and generated as models.
 */
function eventStream(route: RouteContract, schema: z.ZodType) {
  const events = Object.entries(route.stream?.events ?? {}).map(([event, data]) => {
    const name = NAMES.get(data);
    if (!name) throw new Error(`${route.id}: the \`${event}\` event's data is not an exported schema`);
    return [event, { $ref: `#/components/schemas/${name}` }] as const;
  });
  return {
    schema: route.stream?.json
      ? z.string().meta({ description: 'Server-sent events, with `Accept: text/event-stream`.' })
      : schema,
    'x-sse-events': Object.fromEntries(events),
  };
}

function operation(route: RouteContract): ZodOpenApiOperationObject {
  checkPathParams(route);
  const responses: Record<string, ZodOpenApiResponseObject> = {};
  const op: ZodOpenApiOperationObject = {
    operationId: route.id.replace(/\./g, '_'),
    tags: [route.id.split('.')[0] ?? 'api'],
    description: route.spec,
    security: security(route),
    responses,
  };
  const requestParams: NonNullable<ZodOpenApiOperationObject['requestParams']> = {};
  if (route.params) requestParams.path = route.params as z.ZodObject;
  if (route.query) requestParams.query = route.query as z.ZodObject;
  if (route.headers) requestParams.header = route.headers as z.ZodObject;
  if (route.params || route.query || route.headers) op.requestParams = requestParams;
  if (route.body && !isEmpty(route.body)) op.requestBody = { required: true, content: content(route.body) };
  // A route with a 503 of its own keeps its schema, a client reads `code` first (said in the description).
  const answers = maybeBusy(route) ? { 503: contract.ServerBusyBody, ...route.responses } : route.responses;
  for (const [code, schema] of Object.entries(answers)) {
    if (!schema) continue;
    // Optional in the document even where the server always sends them: a generated client must not
    // refuse an answer whose header a proxy or a test fixture dropped (swift-openapi-generator would).
    const headers =
      route.responseHeaders?.[Number(code)]?.partial() ??
      (code === '429' || (code === '503' && maybeBusy(route)) ? RETRY_AFTER : undefined);
    const streamed = code === '200' && route.stream;
    responses[code] = {
      description: STATUS_CODES[Number(code)] ?? code,
      ...(isEmpty(schema) ? {} : { content: content(schema) }),
      ...(streamed
        ? {
            content: {
              ...(route.stream?.json ? content(schema) : {}),
              'text/event-stream': eventStream(route, schema),
            },
          }
        : {}),
      ...(headers ? { headers } : {}),
    };
  }
  return op;
}

type Json = { [key: string]: unknown };
const isNull = (s: unknown) => JSON.stringify(s) === '{"type":"null"}';

/**
 * `anyOf: [X, {type: null}]` as `type: [X's type, 'null']` wherever X is one plain type (a `$ref` to a
 * primitive component is inlined for that). Same meaning, but it is the nullable form that client generators
 * understand: swift-openapi-generator drops an `anyOf` with `null` and, with it, the whole property.
 */
function nullableAsTypeArray(node: unknown, schemas: Record<string, Json>): unknown {
  if (Array.isArray(node)) return node.map((n) => nullableAsTypeArray(n, schemas));
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) out[k] = nullableAsTypeArray(v, schemas);
  const anyOf = out.anyOf;
  if (!Array.isArray(anyOf) || anyOf.length !== 2 || !anyOf.some(isNull)) return out;
  let inner = anyOf.find((s) => !isNull(s)) as Json;
  // The inlined component goes through this pass too, or its own nullable keys stay `anyOf` with null
  // (`Occurrence.recurrence.count` did).
  if (typeof inner.$ref === 'string') {
    const target = schemas[inner.$ref.split('/').pop() ?? ''];
    if (target) inner = nullableAsTypeArray(target, schemas) as Json;
  }
  if (typeof inner.type !== 'string' || inner.anyOf || inner.$ref) return out;
  const { anyOf: _, ...rest } = out;
  const merged: Json = { ...rest, ...inner, type: [inner.type, 'null'] };
  if ('const' in inner) {
    merged.enum = [inner.const, null];
    delete merged.const;
  } else if (Array.isArray(inner.enum)) merged.enum = [...inner.enum, null];
  return merged;
}

/**
 * A boolean `const` (`ok: z.literal(true)`) as a plain boolean: Kotlin and Swift generators turn it into a
 * one-value enum of strings that does not compile or does not decode. A `z.never()` property (`{not: {}}`,
 * a key that is never sent) is dropped: generators read it as "any value".
 */
function simplify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(simplify);
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) out[k] = simplify(v);
  const isBoolean = out.type === 'boolean' || (Array.isArray(out.type) && out.type.includes('boolean'));
  if (isBoolean && typeof out.const === 'boolean') {
    out.description ??= `Always \`${out.const}\`.`;
    delete out.const;
  }
  if (isBoolean && Array.isArray(out.enum)) delete out.enum;
  // `z.union([z.literal(0), z.literal(5)])` as one integer enum: generators make a broken enum of strings
  // from an `anyOf` of number `const`s.
  const consts = Array.isArray(out.anyOf) ? (out.anyOf as Json[]) : [];
  if (consts.length && consts.every((c) => c.type === 'number' && Number.isInteger(c.const))) {
    delete out.anyOf;
    Object.assign(out, { type: 'integer', enum: consts.map((c) => c.const) });
  }
  // `additionalProperties: {}` next to `properties` (a `z.looseObject`) says what an object without the key
  // says already, and openapi-generator's Kotlin models cannot have both named fields and a map.
  if (out.properties && JSON.stringify(out.additionalProperties) === '{}') delete out.additionalProperties;
  const props = out.properties as Json | undefined;
  if (props && typeof props === 'object') {
    for (const [key, value] of Object.entries(props)) {
      if (JSON.stringify(value) !== '{"not":{}}') continue;
      delete props[key];
      if (Array.isArray(out.required)) out.required = out.required.filter((r) => r !== key);
    }
  }
  return out;
}

/**
 * Properties of answers that a server in service may leave out (self-hosted installs older than the field), by
 * component. The server of this repository always sends them, so the zod schemas and the web keep them required;
 * in the document they are optional, or an app would refuse the whole answer of an older server.
 */
const OLDER_SERVERS_OMIT: Record<string, string[]> = {
  AccountSyncStatus: ['last_success_at', 'last_error_at', 'last_error_reason', 'last_error_message'],
  AutodiscoverResult: ['provider', 'oauthAvailable', 'signIn', 'microsoftAccount'],
  CalendarAccount: ['reminders'],
  Invitation: ['verified'],
  PendingInvitation: ['verified'],
  Occurrence: ['color'],
  SearchOccurrence: ['color'],
};

const without = (schema: Json | undefined, names: string[], where: string) => {
  const required = schema?.required;
  if (!schema || !Array.isArray(required) || names.some((n) => !required.includes(n)))
    throw new Error(`${where}: not all of ${names.join(', ')} are required, update OLDER_SERVERS_OMIT`);
  schema.required = required.filter((r) => !names.includes(r as string));
};

function olderServers(doc: Json) {
  const schemas = (doc.components as Json).schemas as Record<string, Json>;
  for (const [name, fields] of Object.entries(OLDER_SERVERS_OMIT)) without(schemas[name], fields, name);
  // The invitation of one mail is written inline.
  const path = (doc.paths as Record<string, Json>)['/api/calendar/invitations/by-message/{id}'] as Json;
  const answer = ((path.get as Json).responses as Record<string, Json>)['200'] as Json;
  const body = ((answer.content as Json)['application/json'] as Json).schema as Json;
  without((body.properties as Record<string, Json>).invitation, ['verified'], 'invitations.by-message');
}

/**
 * A one-value query flag (`inline=1`) as a string with a pattern: generators make an enum class of a
 * parameter `const`, and openapi-generator's Kotlin one emits an invalid name for it (`inline` is a keyword).
 */
function flagParams(paths: Json) {
  for (const ops of Object.values(paths) as Json[])
    for (const op of Object.values(ops) as Json[])
      for (const param of (op.parameters ?? []) as Json[]) {
        const schema = param.schema as Json | undefined;
        if (schema?.type !== 'string' || typeof schema.const !== 'string') continue;
        const value = schema.const;
        delete schema.const;
        schema.pattern = `^${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
        schema.description ??= `Only \`${value}\`.`;
      }
}

function refsIn(node: unknown, found: Set<string>) {
  if (Array.isArray(node)) for (const n of node) refsIn(n, found);
  else if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') found.add(v.split('/').pop() ?? '');
      else refsIn(v, found);
    }
}

/** Drops the components no operation reaches (CardDAV ones, for instance), directly or through another. */
function pruneComponents(doc: Json): Json {
  const schemas = ((doc.components as Json).schemas ?? {}) as Json;
  const kept = new Set<string>();
  const queue = new Set<string>();
  refsIn(doc.paths, queue);
  while (queue.size) {
    const [name] = queue;
    queue.delete(name as string);
    if (kept.has(name as string) || !((name as string) in schemas)) continue;
    kept.add(name as string);
    refsIn(schemas[name as string], queue);
  }
  const pruned = Object.fromEntries(
    Object.entries(schemas)
      .filter(([n]) => kept.has(n))
      .sort(byName),
  );
  return { ...doc, components: { ...(doc.components as Json), schemas: pruned } };
}

const DOC_OPTIONS = {
  // A value read through `.transform()` has no JSON Schema of its own on the response side: it renders as
  // any JSON value there rather than failing the whole document.
  allowEmptySchema: { pipe: { output: true } },
  override: ({ zodSchema, jsonSchema }) => {
    const def = zodSchema._zod.def;
    // Bytes inside a union (an .ics feed or JSON, for instance).
    if (isBinary(zodSchema as unknown as z.ZodType))
      Object.assign(jsonSchema, { type: 'string', format: 'binary' });
    // A plain `z.object` strips unknown keys rather than refusing them, so the server may send more than
    // the contract lists: a generated client must accept extra keys, or one new column breaks every app.
    if (def.type === 'object' && !def.catchall && jsonSchema.additionalProperties === false)
      delete jsonSchema.additionalProperties;
  },
} satisfies CreateDocumentOptions;

/**
 * The variants of a union without discriminator, the one with the most required keys first. Same meaning
 * (`anyOf` and `oneOf` have no order), but generated decoders try the variants in order: `{ok: true}` must
 * not be tried before `{ok: false, code, error}`, which it would accept once the boolean `const` is gone.
 */
function mostSpecificFirst(node: unknown, schemas: Record<string, Json>): unknown {
  if (Array.isArray(node)) return node.map((n) => mostSpecificFirst(n, schemas));
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) out[k] = mostSpecificFirst(v, schemas);
  const required = (s: Json) => {
    const target = typeof s.$ref === 'string' ? (schemas[s.$ref.split('/').pop() ?? ''] ?? s) : s;
    return Array.isArray(target.required) ? target.required.length : 0;
  };
  for (const key of ['anyOf', 'oneOf'] as const) {
    const variants = out[key];
    if (Array.isArray(variants) && !out.discriminator)
      out[key] = variants
        .map((v: Json, i) => ({ v, i, n: required(v) }))
        .sort((a, b) => b.n - a.n || a.i - b.i)
        .map(({ v }) => v);
  }
  return out;
}

const schemasOf = (doc: Json) => ((doc.components as Json)?.schemas ?? {}) as Record<string, Json>;

function postProcess(doc: Json): Json {
  const simple = simplify(nullableAsTypeArray(doc, schemasOf(doc))) as Json;
  return mostSpecificFirst(simple, schemasOf(simple)) as Json;
}

const DESCRIPTION = [
  'Generated from @plimail/contract (packages/contract/scripts/openapi.ts); do not edit by hand.',
  '',
  'Authentication: the `connect.sid` session cookie (web), or under `/api` a device token sent as',
  '`Authorization: Bearer plmd_...` (native apps). Never both on one request. A mutating request',
  'authenticated by the cookie must send `X-Requested-With` (any value); a bearer request needs not.',
  '',
  'Objects are open: the server may send keys this document does not list, so a client must ignore unknown',
  'keys. A free-form object (`additionalProperties: {}`, such as `Account.folder_mappings` or a scheduled',
  "send's `compose`) holds any JSON value: map it to a JSON tree type.",
  '',
  'Any signed-in route may answer `503` with `code: "server_busy"` (`ServerBusyBody`) and `Retry-After`: too many slow',
  'requests at once. Send a GET again after it; leave a write to the user, part of it may be done. Where a `503` has',
  'another meaning too (`smtp_disabled`, `caldav_read_only`...), its schema shows that one: read `code` first.',
  '',
  'Unions with a tag (`Reminder.kind`, `RuleDestination.kind`, `ReconnectReport.connection`) carry a',
  '`discriminator`. The others (`LoginResponse`, `LoginChallenge`, `PasskeyStatus`, `ConnectionProbe`,',
  '`MessageListResponse`...) are told apart by which keys are present; their variants are listed with the',
  'one with the most required keys first, so a decoder that tries them in order picks the right one. A',
  'boolean that is always `true` (`ok`, `requiresTOTP`) is a plain boolean here, for the generators.',
  '',
  'Kotlin client: packages/contract/scripts/kotlin-client.sh (openapi-generator, jvm-retrofit2,',
  'kotlinx.serialization, generateOneOfAnyOfWrappers, `AnyType=JsonElement`), compiled in CI.',
  '',
  'The `/ws` WebSocket (same authentication) is not described here: its messages are in',
  'packages/contract/ws.schema.json (JSON Schema 2020-12), behaviour in specs/ws.md.',
].join('\n');

export function buildDocument() {
  const paths: ZodOpenApiPathsObject = {};
  const routes = Object.entries(contract)
    .filter(([name, value]) => name.endsWith('Routes') && !EXCLUDED_GROUPS.has(name) && isRouteList(value))
    .sort(byName)
    .flatMap(([, value]) => value as unknown as readonly RouteContract[]);
  for (const route of routes) {
    const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    paths[path] ??= {};
    if (paths[path][method]) throw new Error(`two routes for ${route.method} ${route.path}`);
    paths[path][method] = operation(route);
  }
  const doc = createDocument(
    {
      openapi: '3.1.0',
      info: {
        title: 'Plimail API',
        version: PKG.version,
        description: DESCRIPTION,
        license: { name: 'MIT', identifier: 'MIT' },
      },
      servers: [
        {
          url: '{baseUrl}',
          description: 'The Plimail server, e.g. https://mail.example.org (no trailing slash).',
          variables: { baseUrl: { default: 'http://localhost:3000' } },
        },
      ],
      paths,
      components: {
        schemas: namedSchemas(false),
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: 'connect.sid' },
          bearer: {
            type: 'http',
            scheme: 'bearer',
            description: 'A device token (`plmd_...`) from the native app sign-in, `/api` only.',
          },
        },
      },
    },
    DOC_OPTIONS,
  );
  const out = postProcess(doc as unknown as Json);
  flagParams(out.paths as Json);
  olderServers(out);
  return pruneComponents(out);
}

/** The `/ws` messages as JSON Schema 2020-12 definitions: `WsServerEvent` (server to client) and `WsClientMessage`. */
export function buildWsSchema() {
  const doc = postProcess(
    createDocument(
      {
        openapi: '3.1.0',
        info: { title: 'Plimail WebSocket', version: PKG.version },
        components: { schemas: namedSchemas(true) },
      },
      DOC_OPTIONS,
    ) as unknown as Json,
  );
  const defs = JSON.parse(
    JSON.stringify((doc.components as Json).schemas).replaceAll('"#/components/schemas/', '"#/$defs/'),
  ) as Json;
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Plimail WebSocket messages',
    description:
      'Generated from @plimail/contract (packages/contract/scripts/openapi.ts); do not edit by hand. ' +
      'Messages on `GET /ws` (same authentication as the HTTP API), one JSON object per text frame: ' +
      '`WsServerEvent` from the server, `WsClientMessage` from the client. Behaviour: specs/ws.md.',
    'x-version': PKG.version,
    $defs: Object.fromEntries(Object.entries(defs).sort(byName)),
  };
}

// Writes (or checks) only when run as the script, not when a test imports the builders.
const outputs: [string, unknown][] =
  process.argv[1] === fileURLToPath(import.meta.url)
    ? [
        [OUT, buildDocument()],
        [WS_OUT, buildWsSchema()],
      ]
    : [];
for (const [file, value] of outputs) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (!process.argv.includes('--check')) {
    writeFileSync(file, text);
    continue;
  }
  let current = '';
  try {
    current = readFileSync(file, 'utf8');
  } catch {}
  if (current !== text) {
    console.error(`${file} is out of date: run \`pnpm --filter @plimail/contract openapi\`.`);
    process.exitCode = 1;
  }
}
