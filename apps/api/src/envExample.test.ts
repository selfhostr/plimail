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

// The config parser of packages/core lists its variables as schema keys (read through Object.entries, which
// the proxy above does not see by name): take them from its source, so a new key cannot be missed.
const coreConfig = readFileSync(join(root, 'packages/core/src/config.ts'), 'utf8');
const schemaBlock = coreConfig.slice(coreConfig.indexOf('const envSchema'), coreConfig.indexOf('});'));
const schemaNames = [...schemaBlock.matchAll(/^\s+([A-Z][A-Z0-9_]+):\s*z\./gm)].map((m) => m[1] as string);

const readByCode = () => new Set([...namesInSources(), ...namesReadAtBoot(), ...schemaNames]);
const known = (n: string) => (KNOWN_ENV as readonly string[]).includes(n);

/** The backticked upper-case names of a markdown section, from its heading to the next one at the same level. */
function namesInSection(doc: string, heading: string, until: string): string[] {
  const start = doc.indexOf(heading);
  const end = doc.indexOf(until, start + heading.length);
  expect(start, `section ${heading}`).toBeGreaterThanOrEqual(0);
  expect(end, `section ${until}`).toBeGreaterThan(start);
  return [...doc.slice(start, end).matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1] as string);
}

describe('.env.example', () => {
  it('lists every variable the production code reads', () => {
    const read = readByCode();
    const missing = [...read].filter((n) => /^[A-Z][A-Z0-9_]+$/.test(n) && !documented.has(n)).sort();
    expect(missing, `add to ${relative(root, join(root, '.env.example'))}`).toEqual([]);
  });

  it('is documented in docs/CONFIG.md and known to --check-config for every variable the code reads', () => {
    const read = readByCode();
    const names = [...read].filter((n) => /^[A-Z][A-Z0-9_]+$/.test(n) && !UNDOCUMENTED_ALLOWLIST.has(n));
    expect(names.filter((n) => !inConfigDoc.has(n)).sort(), 'add to docs/CONFIG.md').toEqual([]);
    expect(names.filter((n) => !known(n)).sort(), 'add to knownEnv.ts').toEqual([]);
  });

  it('documents nothing in .env.example that the server does not know', () => {
    expect([...documented].filter((n) => !known(n)).sort()).toEqual([]);
  });

  it('puts the required variables first, uncommented and empty of secrets', () => {
    const active = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)];
    expect(active.map((m) => m[1])).toEqual(['SESSION_SECRET', 'ENCRYPTION_KEY', 'DB_PASSWORD', 'APP_URL']);
    for (const name of ['SESSION_SECRET', 'ENCRYPTION_KEY', 'DB_PASSWORD']) {
      expect(active.find((m) => m[1] === name)?.[2]).toBe('');
    }
  });
});

describe('KNOWN_ENV and the operator docs', () => {
  it('reads the parser schema of packages/core', () => {
    expect(schemaNames).toEqual(
      expect.arrayContaining(['DATABASE_URL', 'SESSION_SECRET', 'ENCRYPTION_KEY', 'PORT']),
    );
  });

  it('lists no variable the code no longer reads', () => {
    const read = readByCode();
    expect(
      KNOWN_ENV.filter((n) => !read.has(n)),
      'remove from knownEnv.ts and the docs',
    ).toEqual([]);
  });

  it('documents only known variables in the server sections of docs/CONFIG.md', () => {
    // From the database section to the tooling one: every table row there is a variable the server reads.
    const section = configDoc.slice(
      configDoc.indexOf('## Database and encryption'),
      configDoc.indexOf('## Tests, lab and tooling'),
    );
    const rows = [...section.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map((m) => m[1] as string);
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((n) => !known(n)).sort()).toEqual([]);
  });

  it('names every known variable in docs/self-hosting.md, and only those', () => {
    const doc = readFileSync(join(root, 'docs/self-hosting.md'), 'utf8');
    const names = namesInSection(doc, '## Environment variables', '\n## ');
    expect(KNOWN_ENV.filter((n) => !names.includes(n)).sort(), 'add to docs/self-hosting.md').toEqual([]);
    // The first column of its table names variables only; the prose around it may quote other words.
    const start = doc.indexOf('## Environment variables');
    const firstCells = [
      ...doc.slice(start, doc.indexOf('\n## ', start + 1)).matchAll(/^\|([^|]*)\|/gm),
    ].flatMap((m) => [...(m[1] as string).matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((n) => n[1] as string));
    expect(firstCells.length).toBeGreaterThan(30);
    expect(firstCells.filter((n) => !known(n)).sort()).toEqual([]);
  });
});
