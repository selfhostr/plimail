import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
// @ts-expect-error plain .mjs of the compare container, no types
import { isServerCmdline, serverRssKb } from '../deploy/shadow/compare/serverRss.mjs';

const root = mkdtempSync(join(tmpdir(), 'shadow-proc-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** A fake /proc: one entry per process, as the compare container sees the api's namespace. */
function proc(name: string, procs: Record<number, { cmd: string[]; rssKb: number }>) {
  const dir = join(root, name);
  mkdirSync(dir);
  mkdirSync(join(dir, 'self'));
  for (const [pid, p] of Object.entries(procs)) {
    mkdirSync(join(dir, pid));
    writeFileSync(join(dir, pid, 'cmdline'), `${p.cmd.join('\0')}\0`);
    writeFileSync(
      join(dir, pid, 'status'),
      `Name:\tx\nVmPeak:\t 9 kB\nVmRSS:\t   ${p.rssKb} kB\nThreads:\t1\n`,
    );
  }
  return dir;
}

const tini = { cmd: ['/sbin/tini', '--', 'node', 'dist/server.mjs'], rssKb: 548 };

test('measures node dist/server.mjs, not tini at PID 1', () => {
  const dir = proc('api', {
    1: tini,
    7: { cmd: ['node', 'dist/server.mjs'], rssKb: 183_000 },
    40: { cmd: ['node', 'apiline.mjs'], rssKb: 50_000 },
  });
  assert.equal(serverRssKb(dir), '183000');
});

test('a growing api shows up, so the memory criterion can fail', () => {
  const before = serverRssKb(
    proc('t0', { 1: tini, 7: { cmd: ['node', 'dist/server.mjs'], rssKb: 180_000 } }),
  );
  const later = serverRssKb(
    proc('t8h', { 1: tini, 7: { cmd: ['node', 'dist/server.mjs'], rssKb: 900_000 } }),
  );
  assert.notEqual(before, later);
});

test('unknown when the api is gone, never the RSS of another process', () => {
  assert.equal(
    serverRssKb(proc('gone', { 1: tini, 40: { cmd: ['node', 'apiline.mjs'], rssKb: 50_000 } })),
    'unknown',
  );
  assert.equal(serverRssKb(join(root, 'missing')), 'unknown');
});

test('skips a --check-config run next to the server', () => {
  const dir = proc('check', {
    1: tini,
    7: { cmd: ['node', 'dist/server.mjs'], rssKb: 183_000 },
    3: { cmd: ['node', 'dist/server.mjs', '--check-config=shadow'], rssKb: 60_000 },
  });
  assert.equal(serverRssKb(dir), '183000');
});

test('recognises the server command line with node flags or an absolute path', () => {
  assert.equal(isServerCmdline('node\0dist/server.mjs\0'), true);
  assert.equal(
    isServerCmdline('/usr/local/bin/node\0--max-old-space-size=512\0/app/dist/server.mjs\0'),
    true,
  );
  assert.equal(isServerCmdline('/sbin/tini\0--\0node\0dist/server.mjs\0'), false);
  assert.equal(isServerCmdline('node\0shadow-compare.ts\0'), false);
  assert.equal(isServerCmdline(''), false);
});
