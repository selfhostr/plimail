import { describe, expect, it } from 'vitest';
import type { ManageSieveSession } from './client.ts';
import { SieveError } from './errors.ts';
import { generateScript } from './generate.ts';
import {
  addInclude,
  includesPlimail,
  PLIMAIL_SCRIPT,
  planPlacement,
  readFilters,
  removeInclude,
  saveFilters,
  stopFilters,
} from './install.ts';
import { preludeEnd } from './lexer.ts';
import type { SieveFilters } from './model.ts';

const EXT = ['fileinto', 'imap4flags', 'include', 'vacation'];
const filters: SieveFilters = {
  rules: [
    {
      name: 'Boss',
      logic: 'all',
      conditions: [{ field: 'from', operator: 'contains', value: 'boss@example.org' }],
      actions: [{ type: 'fileinto', folder: 'Work' }],
      stop: true,
    },
  ],
  vacation: null,
};

// A server's scripts in memory, with the calls made to it.
function fakeServer(
  scripts: Record<string, string>,
  active: string | null,
  extensions = EXT,
  opts: { version?: string | null; space?: 'yes' | 'quota' | 'unknown' } = {},
) {
  const calls: string[] = [];
  let current = active;
  const version = opts.version === undefined ? '1.0' : opts.version;
  const session = {
    capabilities: { sieve: extensions, version, maxRedirects: null },
    get canCheckScript() {
      return version !== null;
    },
    async haveSpace(name: string, size: number) {
      calls.push(`space ${name} ${size}`);
      if (opts.space === 'unknown') throw new SieveError('rejected', 'Unknown command');
      return opts.space !== 'quota';
    },
    async listScripts() {
      return Object.keys(scripts).map((name) => ({ name, active: name === current }));
    },
    async getScript(name: string) {
      const s = scripts[name];
      if (s === undefined) throw new SieveError('rejected', 'no', { serverCode: 'NONEXISTENT' });
      return s;
    },
    async checkScript(content: string) {
      calls.push(`check ${content.length}`);
      return { warnings: null };
    },
    async putScript(name: string, content: string) {
      calls.push(`put ${name}`);
      scripts[name] = content;
      return { warnings: null };
    },
    async setActive(name: string | null) {
      calls.push(`activate ${name}`);
      current = name;
    },
  };
  return { session: session as unknown as ManageSieveSession, scripts, calls, active: () => current };
}

const MINE =
  'require ["fileinto"]; # mine\r\nif header :contains "subject" "include" {\r\n  fileinto "x";\r\n}\r\n';

describe('includesPlimail / addInclude', () => {
  it('adds the include after the leading requires and keeps every other byte', () => {
    const out = addInclude(MINE);
    const at = preludeEnd(MINE);
    expect(out.slice(0, at)).toBe(MINE.slice(0, at));
    expect(out.slice(-(MINE.length - at))).toBe(MINE.slice(at));
    expect(out.slice(at, out.length - (MINE.length - at))).toBe(
      '# Plimail filters (Settings > Server filters), kept in the script "plimail"\r\nrequire "include";\r\ninclude :personal "plimail";\r\n',
    );
    expect(includesPlimail(MINE)).toBe(false);
    expect(includesPlimail(out)).toBe(true);
  });

  it('keeps the line ends of the script it edits', () => {
    expect(addInclude('keep;\n')).toBe(
      '# Plimail filters (Settings > Server filters), kept in the script "plimail"\nrequire "include";\ninclude :personal "plimail";\nkeep;\n',
    );
    expect(addInclude('require "a"; keep;')).toMatch(/^require "a";\n# Plimail[\s\S]*"plimail";\n keep;$/);
  });

  it('only counts a real personal include of plimail', () => {
    expect(includesPlimail('require "include";\ninclude :once :personal "plimail";\n')).toBe(true);
    expect(includesPlimail('require "include";\ninclude :global "plimail";\n')).toBe(false);
    expect(includesPlimail('# include "plimail";\nkeep;\n')).toBe(false);
    expect(includesPlimail('if header :is "x" "include \\"plimail\\";" { keep; }\n')).toBe(false);
    expect(includesPlimail('require "include";\ninclude "plimail2";\n')).toBe(false);
  });
});

describe('planPlacement', () => {
  it('activates, includes, or reports the conflict', () => {
    expect(planPlacement(null, EXT)).toEqual({ kind: 'activate' });
    expect(planPlacement({ name: PLIMAIL_SCRIPT, content: '' }, EXT)).toEqual({ kind: 'active' });
    expect(planPlacement({ name: 'mine', content: addInclude(MINE) }, [])).toEqual({
      kind: 'included',
      active: 'mine',
    });
    expect(planPlacement({ name: 'mine', content: MINE }, EXT)).toEqual({
      kind: 'include',
      active: 'mine',
      content: addInclude(MINE),
    });
    expect(planPlacement({ name: 'mine', content: MINE }, ['fileinto'])).toEqual({
      kind: 'conflict',
      active: 'mine',
    });
  });
});

describe('saveFilters', () => {
  it('stores and activates its script when none is active', async () => {
    const f = fakeServer({}, null);
    expect(await saveFilters(f.session, filters)).toEqual({ placement: 'active', active: PLIMAIL_SCRIPT });
    expect(f.scripts[PLIMAIL_SCRIPT]).toBe(generateScript(filters, { extensions: EXT }));
    expect(f.active()).toBe(PLIMAIL_SCRIPT);
  });

  it("includes its script in the user's active one, written after its own", async () => {
    const f = fakeServer({ mine: MINE }, 'mine');
    expect(await saveFilters(f.session, filters)).toEqual({ placement: 'included', active: 'mine' });
    expect(f.calls.filter((c) => c.startsWith('put'))).toEqual(['put plimail', 'put mine']);
    expect(f.scripts.mine).toBe(addInclude(MINE));
    expect(f.active()).toBe('mine');
    // the next save leaves the user's script alone
    f.calls.length = 0;
    await saveFilters(f.session, { rules: [], vacation: null });
    expect(f.calls.filter((c) => c.startsWith('put'))).toEqual(['put plimail']);
    expect(f.scripts.mine).toBe(addInclude(MINE));
  });

  it('ends a stopping rule with return, so an including script still runs after it', async () => {
    const f = fakeServer({ mine: MINE }, 'mine');
    await saveFilters(f.session, filters);
    const own = f.scripts.plimail ?? '';
    expect(own).toContain('require ["fileinto", "include"];');
    expect(own).toContain('  return;\r\n');
    expect(own).not.toContain('stop;');
    // without include on the server the script can only be the active one: stop stays
    const g = fakeServer({}, null, ['fileinto']);
    await saveFilters(g.session, filters);
    expect(g.scripts.plimail).toContain('  stop;\r\n');
    expect(g.scripts.plimail).not.toContain('include');
  });

  it('skips CHECKSCRIPT on a server older than RFC 5804 and lets PUTSCRIPT check', async () => {
    const f = fakeServer({ mine: MINE }, 'mine', EXT, { version: null });
    await saveFilters(f.session, filters);
    expect(f.calls.filter((c) => c.startsWith('check'))).toEqual([]);
    expect(f.calls.filter((c) => c.startsWith('put'))).toEqual(['put plimail', 'put mine']);
  });

  it('writes nothing when either script would not fit the quota', async () => {
    const f = fakeServer({ mine: MINE }, 'mine', EXT, { space: 'quota' });
    await expect(saveFilters(f.session, filters)).rejects.toMatchObject({
      code: 'rejected',
      serverCode: 'QUOTA',
    });
    expect(f.calls.filter((c) => c.startsWith('put'))).toEqual([]);
    expect(f.scripts).toEqual({ mine: MINE });
    const content = generateScript(filters, { extensions: EXT });
    const g = fakeServer({ mine: MINE }, 'mine');
    await saveFilters(g.session, filters);
    expect(g.calls.filter((c) => c.startsWith('space'))).toEqual([
      `space plimail ${Buffer.byteLength(content)}`,
      `space mine ${Buffer.byteLength(addInclude(MINE))}`,
    ]);
  });

  it('saves anyway when the server does not answer HAVESPACE', async () => {
    const f = fakeServer({}, null, EXT, { space: 'unknown' });
    expect(await saveFilters(f.session, filters)).toEqual({ placement: 'active', active: PLIMAIL_SCRIPT });
  });

  it('writes nothing when the server cannot include it next to an active script', async () => {
    const f = fakeServer({ mine: MINE }, 'mine', ['fileinto']);
    await expect(saveFilters(f.session, filters)).rejects.toMatchObject({
      code: 'active_conflict',
      active: 'mine',
    });
    expect(f.calls).toEqual([]);
    expect(f.scripts).toEqual({ mine: MINE });
  });

  it('replaces a script edited by hand only with force', async () => {
    const edited = `${generateScript(filters, { extensions: EXT })}keep;\r\n`;
    const f = fakeServer({ plimail: edited }, 'plimail');
    await expect(saveFilters(f.session, filters)).rejects.toMatchObject({ code: 'managed_edited' });
    expect(f.calls).toEqual([]);
    await saveFilters(f.session, filters, { force: true });
    expect(f.scripts.plimail).toBe(generateScript(filters, { extensions: EXT }));
  });

  it('reads what is stored and whether it runs', async () => {
    const f = fakeServer({ mine: MINE }, 'mine', ['fileinto']);
    expect(await readFilters(f.session)).toEqual({
      status: 'absent',
      filters: null,
      active: 'mine',
      placement: 'inactive',
      canInclude: false,
    });
    const g = fakeServer(
      { mine: addInclude(MINE), plimail: generateScript(filters, { extensions: EXT }) },
      'mine',
    );
    expect(await readFilters(g.session)).toEqual({
      status: 'managed',
      filters,
      active: 'mine',
      placement: 'included',
      canInclude: true,
    });
  });
});

describe('stopFilters', () => {
  it("deactivates Plimail's script and keeps it stored", async () => {
    const f = fakeServer({}, null);
    await saveFilters(f.session, filters);
    const before = f.scripts[PLIMAIL_SCRIPT];
    expect(await stopFilters(f.session)).toBe('off');
    expect(f.active()).toBeNull();
    expect(f.scripts[PLIMAIL_SCRIPT]).toBe(before);
    expect(await stopFilters(f.session)).toBe('none');
  });

  it("gives the user's own script back byte for byte, still active", async () => {
    for (const mine of [MINE, 'keep;\n']) {
      const f = fakeServer({ mine }, 'mine');
      await saveFilters(f.session, filters);
      expect(f.scripts.mine).not.toBe(mine);
      expect(await stopFilters(f.session)).toBe('off');
      expect(f.scripts.mine).toBe(mine);
      expect(f.active()).toBe('mine');
    }
  });

  it('empties its own script when the user wrote the include, unless it was edited by hand', async () => {
    const mine = 'require "include";\ninclude "plimail";\nkeep;\n';
    expect(removeInclude(mine)).toBeNull();
    const f = fakeServer({ mine, [PLIMAIL_SCRIPT]: generateScript(filters, { extensions: EXT }) }, 'mine');
    expect(await stopFilters(f.session)).toBe('off');
    expect(f.scripts.mine).toBe(mine);
    expect(await readFilters(f.session)).toMatchObject({ filters: { rules: [], vacation: null } });
    const g = fakeServer({ mine, [PLIMAIL_SCRIPT]: 'keep;\n' }, 'mine');
    expect(await stopFilters(g.session)).toBe('kept');
    expect(g.calls).toEqual([]);
  });

  it("touches nothing where nothing of Plimail's runs", async () => {
    const f = fakeServer({ mine: MINE, [PLIMAIL_SCRIPT]: 'keep;' }, 'mine');
    expect(await stopFilters(f.session)).toBe('none');
    expect(f.calls).toEqual([]);
  });
});
