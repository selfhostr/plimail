import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

function composeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return composeFiles(path);
    return /(^|[./-])compose[^/]*\.ya?ml$|^docker-compose\.ya?ml$/.test(name) ? [path] : [];
  });
}

describe('e2e compose files', () => {
  const files = composeFiles(root);

  it('finds the compose files', () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
  });

  it.each(files.map((f) => [f.slice(root.length), f]))(
    '%s publishes ports on 127.0.0.1 only',
    (_name, file) => {
      const lines = readFileSync(file as string, 'utf8').split('\n');
      const published = lines.filter(
        (l) => /^\s+- ["']?[^\s"']*:\d+["']?\s*$/.test(l) && !l.includes('/') && !l.includes('host-gateway'),
      );
      const open = published.filter((l) => !/^\s+- ["']?127\.0\.0\.1:/.test(l));
      expect(open).toEqual([]);
    },
  );
});
