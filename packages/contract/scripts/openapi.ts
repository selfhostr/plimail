// Writes packages/contract/openapi.json from the routes of this package, for the generated mobile clients
// (Swift, Kotlin). The contract stays the source of truth: nothing here changes a route. `--check` exits 1
// when the committed file is not what the contract gives today (CI runs it).
import { readFileSync, writeFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  createDocument,
  type ZodOpenApiOperationObject,
  type ZodOpenApiPathsObject,
  type ZodOpenApiResponseObject,
} from 'zod-openapi';
import * as contract from '../src/index.ts';
import type { RouteContract } from '../src/route.ts';

const OUT = fileURLToPath(new URL('../openapi.json', import.meta.url));

const isRouteList = (v: unknown): v is readonly RouteContract[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((r) => typeof r === 'object' && r && 'id' in r && 'method' in r);

const isEmpty = (s: z.ZodType) => s instanceof z.ZodUndefined || s instanceof z.ZodVoid;
// `BinaryBody` and the one inline `z.instanceof(Uint8Array)`: the only custom schemas of the contract.
const isBinary = (s: z.ZodType) => s instanceof z.ZodCustom;

/** Every exported schema with a type-like name becomes a component, so clients get named models. */
function namedSchemas(): Record<string, z.ZodType> {
  const seen = new Set<z.ZodType>();
  const out: Record<string, z.ZodType> = {};
  for (const [name, value] of Object.entries(contract).sort(([a], [b]) => a.localeCompare(b))) {
    if (!(value instanceof z.ZodType) || !/^[A-Z]/.test(name)) continue;
    if (seen.has(value) || isEmpty(value) || value instanceof z.ZodCustom) continue;
    seen.add(value);
    out[name] = value;
  }
  return out;
}

function content(schema: z.ZodType) {
  if (isBinary(schema))
    return { 'application/octet-stream': { schema: z.string().meta({ format: 'binary' }) } };
  return { 'application/json': { schema } };
}

function operation(route: RouteContract): ZodOpenApiOperationObject {
  const responses: Record<string, ZodOpenApiResponseObject> = {};
  const op: ZodOpenApiOperationObject = {
    operationId: route.id.replace(/\./g, '_'),
    tags: [route.id.split('.')[0] ?? 'api'],
    description: route.spec,
    // Either one: the browser's cookie, or a native app's device token (specs/api/auth.md#device-tokens).
    security: route.auth === 'session' ? [{ session: [] }, { deviceToken: [] }] : [],
    responses,
  };
  const requestParams: NonNullable<ZodOpenApiOperationObject['requestParams']> = {};
  if (route.params) requestParams.path = route.params as z.ZodObject;
  if (route.query) requestParams.query = route.query as z.ZodObject;
  if (route.params || route.query) op.requestParams = requestParams;
  if (route.body && !isEmpty(route.body)) op.requestBody = { required: true, content: content(route.body) };
  for (const [code, schema] of Object.entries(route.responses)) {
    if (!schema) continue;
    responses[code] = {
      description: STATUS_CODES[Number(code)] ?? code,
      ...(isEmpty(schema) ? {} : { content: content(schema) }),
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
  if (typeof inner.$ref === 'string') inner = schemas[inner.$ref.split('/').pop() ?? ''] ?? inner;
  if (typeof inner.type !== 'string' || inner.anyOf || inner.$ref) return out;
  const { anyOf: _, ...rest } = out;
  const merged: Json = { ...rest, ...inner, type: [inner.type, 'null'] };
  if ('const' in inner) {
    merged.enum = [inner.const, null];
    delete merged.const;
  } else if (Array.isArray(inner.enum)) merged.enum = [...inner.enum, null];
  return merged;
}

export function buildDocument() {
  const paths: ZodOpenApiPathsObject = {};
  const routes = Object.entries(contract)
    // `davRoutes` is CardDAV for DAV clients (PROPFIND, REPORT...), which OpenAPI 3.1 cannot describe.
    .filter(([name, value]) => name.endsWith('Routes') && name !== 'davRoutes' && isRouteList(value))
    .sort(([a], [b]) => a.localeCompare(b))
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
        version: '1',
        description:
          'Generated from @plimail/contract (packages/contract/scripts/openapi.ts); do not edit by hand. ' +
          'A mutating request authenticated by the session cookie must send `X-Requested-With`. ' +
          'Native apps send `Authorization: Bearer plmd_...` (auth.deviceLogin) instead, never with the cookie.',
      },
      paths,
      components: {
        schemas: namedSchemas(),
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: 'connect.sid' },
          deviceToken: { type: 'http', scheme: 'bearer' },
        },
      },
    },
    // A value read through `.transform()` has no JSON Schema of its own on the response side: it renders as
    // any JSON value there rather than failing the whole document.
    {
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
    },
  );
  return nullableAsTypeArray(doc, (doc.components?.schemas ?? {}) as Record<string, Json>);
}

const text = `${JSON.stringify(buildDocument(), null, 2)}\n`;
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(OUT, 'utf8');
  } catch {}
  if (current !== text) {
    console.error(
      'packages/contract/openapi.json is out of date: run `pnpm --filter @plimail/contract openapi`.',
    );
    process.exit(1);
  }
} else {
  writeFileSync(OUT, text);
}
