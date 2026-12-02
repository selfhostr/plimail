// Keeps the root `.env.example` complete: every variable the production code reads must appear there,
// as a value or as a commented-out line.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { configCheckRequested, readBootConfig } from './bootConfig.ts';
import { KNOWN_ENV } from './knownEnv.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const example = readFileSync(join(root, '.env.example'), 'utf8');
const documented = new Set([...example.matchAll(/^#?\s?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1] as string));

const configDoc = readFileSync(join(root, 'docs/CONFIG.md'), 'utf8');
const inConfigDoc = new Set([...configDoc.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1] as string));

/** Read by production code but deliberately undocumented: none today. Add a name here only with a reason. */
const UNDOCUMENTED_ALLOWLIST = new Set<string>([]);

/** Names the code looks up through an env object, found by reading production sources. */
function namesInSources(): Set<string> {
  const found = new Set<string>();
  const dirs = [join(root, 'apps/api/src')];
  for (const pkg of readdirSync(join(root, 'packages'))) dirs.push(join(root, 'packages', pkg, 'src'));
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== 'testing' && entry !== 'fixtures') walk(path);
      } else if (path.endsWith('.ts') && !path.endsWith('.test.ts')) {
        const text = readFileSync(path, 'utf8');
        for (const m of text.matchAll(/\benv(?:\.|\[['"])([A-Z][A-Z0-9_]+)/g)) found.add(m[1] as string);
      }
    }
  };
  for (const dir of dirs) walk(dir);
  return found;
}

/** Names read while validating the configuration, however they are accessed (destructuring, Object.entries). */
function namesReadAtBoot(): Set<string> {
  const seen = new Set<string>();
  const env = new Proxy({} as Record<string, string | undefined>, {
    get(_t, key) {
      if (typeof key === 'string') seen.add(key);
      return undefined;
    },
    has(_t, key) {
      if (typeof key === 'string') seen.add(key);
      return false;
    },
  });
  try {
    readBootConfig(env);
  } catch {
    // An empty environment is invalid; only the reads matter.
  }
  configCheckRequested(['node', 'server'], env);
  return seen;
}

// The config parser lists its variables in a schema, so also name the ones it reads by key.
const schemaNames = [
  'DATABASE_URL',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'PORT',
  'LOG_LEVEL',
];

describe('.env.example', () => {
  it('lists every variable the production code reads', () => {
    const read = new Set([...namesInSources(), ...namesReadAtBoot(), ...schemaNames]);
    const missing = [...read].filter((n) => /^[A-Z][A-Z0-9_]+$/.test(n) && !documented.has(n)).sort();
    expect(missing, `add to ${relative(root, join(root, '.env.example'))}`).toEqual([]);
  });

  it('is documented in docs/CONFIG.md and known to --check-config for every variable the code reads', () => {
    const read = new Set([...namesInSources(), ...namesReadAtBoot(), ...schemaNames]);
    const names = [...read].filter((n) => /^[A-Z][A-Z0-9_]+$/.test(n) && !UNDOCUMENTED_ALLOWLIST.has(n));
    expect(names.filter((n) => !inConfigDoc.has(n)).sort(), 'add to docs/CONFIG.md').toEqual([]);
    expect(
      names.filter((n) => !(KNOWN_ENV as readonly string[]).includes(n)).sort(),
      'add to knownEnv.ts',
    ).toEqual([]);
  });

  it('documents nothing in .env.example that the server does not know', () => {
    expect([...documented].filter((n) => !(KNOWN_ENV as readonly string[]).includes(n)).sort()).toEqual([]);
  });

  it('puts the required variables first, uncommented and empty of secrets', () => {
    const active = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)];
    expect(active.map((m) => m[1])).toEqual(['SESSION_SECRET', 'ENCRYPTION_KEY', 'DB_PASSWORD', 'APP_URL']);
    for (const name of ['SESSION_SECRET', 'ENCRYPTION_KEY', 'DB_PASSWORD']) {
      expect(active.find((m) => m[1] === name)?.[2]).toBe('');
    }
  });
});
