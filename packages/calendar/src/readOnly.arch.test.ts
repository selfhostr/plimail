import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// Architecture: CALDAV_READ_ONLY has one point of control. A write verb (PUT, DELETE, MOVE, MKCALENDAR,
// PROPPATCH, POST, ...) may be written only in `caldavClient.ts`, whose `#request` is the one function that
// calls the transport and asserts the verb first, and (as the check itself) in `readOnly.ts`. Any other
// calendar code that names a write verb, or reaches the network on its own, fails here
// (specs/api/calendar.md, "Calendar writes switched off").

const ROOT = join(import.meta.dirname, '..', '..', '..');
const DIRS = [join(ROOT, 'packages', 'calendar', 'src'), join(ROOT, 'apps', 'api', 'src', 'calendar')];
const CLIENT = 'packages/calendar/src/caldavClient.ts';
const TRANSPORT = 'apps/api/src/calendar/transport.ts';
const ALLOWED = new Set([CLIENT, 'packages/calendar/src/readOnly.ts']);
const CODE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const TESTS =
  /(?:\.test|\.arch\.test)\.[cm]?[jt]s$|\/testing\/|\/fixtures\/|\/test[A-Z][A-Za-z]*\.ts$|\/fake[A-Z][A-Za-z]*\.ts$/;

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (CODE.test(entry.name)) yield full;
  }
}

const rel = (f: string) => relative(ROOT, f).split(sep).join('/');
const sources = () =>
  DIRS.flatMap((d) => [...files(d)])
    .map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8') }))
    .filter(({ file }) => !TESTS.test(`/${file}`) && !TESTS.test(file));

const WRITE_VERB = /['"`](?:PUT|DELETE|MOVE|COPY|MKCALENDAR|MKCOL|PROPPATCH|POST|PATCH|LOCK|UNLOCK)['"`]/;

describe('one point of control for CalDAV writes', () => {
  it('no write verb is written outside the client and the check', () => {
    const found = sources()
      .filter(({ file, text }) => !ALLOWED.has(file) && WRITE_VERB.test(text))
      .map(({ file }) => file);
    expect(found).toEqual([]);
  });

  it('only the client and the pinned fetch reach the network', () => {
    const NETWORK =
      /node:https?|undici|XMLHttpRequest|\bhttps?\.request\b|globalThis\.fetch|(?<!async )(?<![\w.#])fetch\s*\(/;
    const found = sources()
      .filter(({ file, text }) => file !== CLIENT && file !== TRANSPORT && NETWORK.test(stripComments(text)))
      .map(({ file }) => file);
    // wire.ts only hands the pinned fetch to the services (fetchPublic: a plain GET of an invitation link).
    expect(found.filter((f) => f !== 'apps/api/src/calendar/wire.ts')).toEqual([]);
  });

  it('the client asserts the verb in #request before it calls the transport, and nowhere else calls it', () => {
    const text = readFileSync(join(ROOT, CLIENT), 'utf8');
    const start = text.indexOf('async #request(');
    expect(start).toBeGreaterThan(0);
    const assertAt = text.indexOf('assertCaldavMethodAllowed(method)', start);
    const fetchAt = text.indexOf('this.#transport.fetch(', start);
    expect(assertAt).toBeGreaterThan(start);
    expect(assertAt).toBeLessThan(fetchAt);
    expect(text.match(/#transport\.fetch\(/g)).toHaveLength(1);
  });

  it('the network transport asserts the verb before any lookup or socket', () => {
    const text = readFileSync(join(ROOT, TRANSPORT), 'utf8');
    const fn = text.indexOf('export function pinnedFetch');
    const assertAt = text.indexOf('assertCaldavMethodAllowed(', fn);
    expect(assertAt).toBeGreaterThan(fn);
    for (const later of ['new URL(url)', 'mod.request(', 'guardedLookup(']) {
      expect(assertAt).toBeLessThan(text.indexOf(later, fn));
    }
  });

  it('the rule catches the usual forms', () => {
    expect(WRITE_VERB.test("client.request('PUT', url)")).toBe(true);
    expect(WRITE_VERB.test('{ method: "DELETE" }')).toBe(true);
    expect(WRITE_VERB.test("method: 'PROPFIND'")).toBe(false);
  });
});

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}
