// zod's schemas carry a `toJSONSchema()` method, which drags the whole JSON Schema generator (some 7 KB gzipped)
// into any bundle that creates one: and the web creates all of the contract's, for it parses what the API answers.
// The web never makes a JSON Schema (the OpenAPI document is written by `packages/contract/scripts/openapi.ts`, in
// node), so in the browser build the generator is replaced by stubs that throw if ever called. What the schemas
// read from the other half of that file (`aggregateChecks`, behind `minLength`, `maxValue`...) is kept.
// A zod upgrade that moves either marker fails the build, rather than quietly bringing the weight back.
import type { Plugin } from 'vite';

const GENERATOR = /\/zod\/v4\/core\/to-json-schema\.js$/;
const PROCESSORS = /\/zod\/v4\/core\/json-schema-processors\.js$/;
const UNAVAILABLE = 'toJSONSchema is not part of the web build (see apps/web/build/noJsonSchema.ts)';

/** `to-json-schema.js`, with every export a stub. */
export const generatorStub = `const unavailable = () => { throw new Error(${JSON.stringify(UNAVAILABLE)}); };
export const initializeContext = unavailable;
export const handleUnrepresentable = unavailable;
export const processSchema = unavailable;
export { unavailable as process };
export const extractDefs = unavailable;
export const finalize = unavailable;
export const createToJSONSchemaMethod = () => unavailable;
export const createStandardJSONSchemaMethod = () => unavailable;
`;

/** `json-schema-processors.js` reduced to `aggregateChecks` and what it uses, the processors being empty exports. */
export function reduceProcessors(code: string): string {
  const cut = code.indexOf('const formatMap = {');
  const start = code.indexOf('import { BIGINT_FORMAT_RANGES');
  if (cut === -1 || start === -1 || !code.includes('export function aggregateChecks(')) {
    throw new Error('zod changed: apps/web/build/noJsonSchema.ts no longer finds what it removes');
  }
  const names = [...code.matchAll(/^export const (\w+) =/gm)].map((m) => m[1]);
  const util = /^import \{ BIGINT_FORMAT_RANGES[^\n]*\n/m.exec(code.slice(start))?.[0];
  if (!util) throw new Error('zod changed: apps/web/build/noJsonSchema.ts no longer finds its import');
  const body = code.slice(code.indexOf('const narrowMin'), cut);
  const unused = names.filter((n) => n !== 'allProcessors').map((n) => `export const ${n} = undefined;`);
  return `${util}${body}export const allProcessors = {};
${unused.join('\n')}
export function toJSONSchema() { throw new Error(${JSON.stringify(UNAVAILABLE)}); }
`;
}

export function noJsonSchema(): Plugin {
  return {
    name: 'plimail-no-json-schema',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const path = id.replaceAll('\\', '/');
      if (GENERATOR.test(path)) return { code: generatorStub, map: null };
      if (PROCESSORS.test(path)) return { code: reduceProcessors(code), map: null };
      return null;
    },
  };
}
