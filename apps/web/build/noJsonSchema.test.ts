import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatorStub, reduceProcessors } from './noJsonSchema.ts';

const zodDir = dirname(createRequire(import.meta.url).resolve('zod/package.json'));
const zodFile = (name: string) => readFileSync(join(zodDir, 'v4/core', name), 'utf8');

describe('the web build without the JSON Schema generator of zod', () => {
  it('keeps aggregateChecks and the exports the classic schemas import, and drops the processors', () => {
    const code = reduceProcessors(zodFile('json-schema-processors.js'));
    expect(code).toContain('export function aggregateChecks(');
    expect(code).toContain('export function toJSONSchema()');
    expect(code).not.toContain('stringProcessor = (');
    expect(code).not.toContain('./to-json-schema.js');
    for (const m of zodFile('json-schema-processors.js').matchAll(/^export const (\w+Processor) =/gm)) {
      expect(code).toContain(`export const ${m[1]} = undefined;`);
    }
  });

  it('fails loudly when zod no longer looks as expected', () => {
    expect(() => reduceProcessors('export const x = 1;')).toThrow(/zod changed/);
  });

  it('stubs every export of the generator that zod re-exports', () => {
    for (const m of zodFile('to-json-schema.js').matchAll(/^export (?:function|const) (\w+)/gm)) {
      expect(generatorStub).toMatch(new RegExp(`export const ${m[1]} `));
    }
  });
});
