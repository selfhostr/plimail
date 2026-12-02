// The client runs in browsers and React Native: everything it pulls from the contract must be browser-safe.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const contractSrc = fileURLToPath(new URL('../../contract/src', import.meta.url));
const allowedBare = new Set(['zod']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

function foreignImports(code: string): string[] {
  const specs = [
    ...code.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g),
  ];
  return specs.map((m) => (m[1] ?? m[2]) as string).filter((s) => !s.startsWith('.') && !allowedBare.has(s));
}

describe('@plimail/contract is browser-safe', () => {
  it('detects a node: import', () => {
    expect(foreignImports("import { readFileSync } from 'node:fs';\nimport { z } from 'zod';")).toEqual([
      'node:fs',
    ]);
  });

  it('imports nothing but zod and its own files', () => {
    const offenders = sources(contractSrc).flatMap((file) =>
      foreignImports(readFileSync(file, 'utf8')).map((s) => `${file}: ${s}`),
    );
    expect(offenders).toEqual([]);
  });
});
