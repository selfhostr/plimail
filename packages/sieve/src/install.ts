// Where Plimail's script sits on the server. A server runs one active script. Plimail writes only
// its own script, `plimail`, and never rewrites a script the user wrote:
// - no active script: `plimail` becomes the active one;
// - `plimail` is active, or the active script already includes it: nothing to do;
// - the user's script is active and the server has `include` (RFC 6609): two lines go after its
//   leading `require`s, `require "include";` and `include :personal "plimail";`. The rest of it is
//   kept byte for byte, and Plimail's rules run first. A rule of Plimail's that stops ends with
//   `return` there (see generate.ts), so the user's script still runs after it;
// - otherwise the save stops with `active_conflict`, before anything is written, naming the
//   active script: the user chooses (activate Plimail's script, or add the include by hand).
import type { ManageSieveSession } from './client.ts';
import { SieveError } from './errors.ts';
import { generateScript, SieveScriptError } from './generate.ts';
import { lex, preludeEnd } from './lexer.ts';
import type { SieveFilters } from './model.ts';
import { readScript, type ScriptRead } from './parse.ts';

export const PLIMAIL_SCRIPT = 'plimail';

/** True when `src` has `include [:personal] [:once] [:optional] "plimail";`. */
export function includesPlimail(src: string): boolean {
  const tokens = lex(src).filter((t) => t.type !== 'comment');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.type !== 'word' || t.value.toLowerCase() !== 'include') continue;
    let global = false;
    let j = i + 1;
    for (; tokens[j]?.type === 'word'; j++) {
      const tag = (tokens[j] as { value: string }).value.toLowerCase();
      if (tag === ':global') global = true;
    }
    const name = tokens[j];
    const semi = tokens[j + 1];
    if (
      !global &&
      name?.type === 'string' &&
      name.value === PLIMAIL_SCRIPT &&
      semi?.type === 'punct' &&
      semi.value === ';'
    )
      return true;
  }
  return false;
}

const includeLines = (nl: string): string =>
  [
    '# Plimail filters (Settings > Server filters), kept in the script "plimail"',
    'require "include";',
    `include :personal "${PLIMAIL_SCRIPT}";`,
    '',
  ].join(nl);

/** `src` without the lines `addInclude` put there; null when it includes Plimail's script in another way. */
export function removeInclude(src: string): string | null {
  const lines = ['\r\n', '\n'].map(includeLines).find((l) => src.includes(l));
  if (lines === undefined) return null;
  const out = src.replace(lines, () => '');
  return includesPlimail(out) ? null : out;
}

/** `src` with the include of Plimail's script added after its leading `require`s. */
export function addInclude(src: string): string {
  const nl = src.includes('\r\n') || src === '' ? '\r\n' : '\n';
  const lines = includeLines(nl);
  const at = preludeEnd(src);
  const before = src.slice(0, at);
  const sep = before === '' || before.endsWith('\n') ? '' : nl;
  return `${before}${sep}${lines}${src.slice(at)}`;
}

export type Placement =
  | { kind: 'active' }
  | { kind: 'included'; active: string }
  | { kind: 'activate' }
  | { kind: 'include'; active: string; content: string }
  | { kind: 'conflict'; active: string };

/** What to do so that Plimail's script runs, given the active script (null: none). */
export function planPlacement(
  active: { name: string; content: string } | null,
  extensions: readonly string[],
): Placement {
  if (!active) return { kind: 'activate' };
  if (active.name === PLIMAIL_SCRIPT) return { kind: 'active' };
  if (includesPlimail(active.content)) return { kind: 'included', active: active.name };
  if (!extensions.some((e) => e.toLowerCase() === 'include'))
    return { kind: 'conflict', active: active.name };
  return { kind: 'include', active: active.name, content: addInclude(active.content) };
}

export type FiltersOnServer = ScriptRead & {
  /** The active script, null when none is. */
  active: string | null;
  /**
   * `active`: Plimail's script is the active one. `included`: the active script includes it.
   * `inactive`: it is not run (none stored yet, or the user's script is active and does not
   * include it); the next save installs it, or answers `active_conflict` when `canInclude` is false.
   */
  placement: 'active' | 'included' | 'inactive';
  canInclude: boolean;
};

// CHECKSCRIPT came with RFC 5804, which servers announce with VERSION; an older one answers it with
// NO. PUTSCRIPT checks the script anyway, so nothing invalid is stored without it.
async function check(session: ManageSieveSession, content: string): Promise<void> {
  if (session.canCheckScript) await session.checkScript(content);
}

// HAVESPACE first, so a full quota stops the save before anything is written (the include case
// writes two scripts). A server that does not answer it is let through: PUTSCRIPT still says QUOTA.
async function ensureSpace(session: ManageSieveSession, name: string, content: string): Promise<void> {
  let fits = true;
  try {
    fits = await session.haveSpace(name, Buffer.byteLength(content, 'utf8'));
  } catch (err) {
    if (!(err instanceof SieveError) || err.code !== 'rejected') throw err;
  }
  if (!fits) {
    throw new SieveError('rejected', `There is no room on the server for the script "${name}"`, {
      serverCode: 'QUOTA',
    });
  }
}

async function getOrNull(session: ManageSieveSession, name: string): Promise<string | null> {
  try {
    return await session.getScript(name);
  } catch (err) {
    if (err instanceof SieveError && err.serverCode === 'NONEXISTENT') return null;
    throw err;
  }
}

async function snapshot(session: ManageSieveSession) {
  const scripts = await session.listScripts();
  const own = scripts.some((s) => s.name === PLIMAIL_SCRIPT)
    ? await getOrNull(session, PLIMAIL_SCRIPT)
    : null;
  const activeName = scripts.find((s) => s.active)?.name ?? null;
  const active =
    activeName === null
      ? null
      : {
          name: activeName,
          content:
            activeName === PLIMAIL_SCRIPT ? (own ?? '') : ((await getOrNull(session, activeName)) ?? ''),
        };
  return { own, active };
}

/** Plimail's rules and reply as the server holds them, and whether they run. */
export async function readFilters(session: ManageSieveSession): Promise<FiltersOnServer> {
  const { own, active } = await snapshot(session);
  const plan = planPlacement(active, session.capabilities.sieve);
  const placement = plan.kind === 'active' ? 'active' : plan.kind === 'included' ? 'included' : 'inactive';
  return {
    ...readScript(own),
    active: active?.name ?? null,
    placement,
    canInclude: plan.kind !== 'conflict',
  };
}

/**
 * Writes Plimail's script for `filters` (already validated) and makes sure it runs. Throws
 * `SieveScriptError` `managed_edited` (the script was changed by hand; pass `force` once the user
 * agreed to lose that), `active_conflict` (see above) or `extension_missing`, all before anything is
 * written, and `SieveError` `rejected` when the server refuses a script.
 */
export async function saveFilters(
  session: ManageSieveSession,
  filters: SieveFilters,
  opts: { force?: boolean } = {},
): Promise<{ placement: 'active' | 'included'; active: string }> {
  const { sieve: extensions, maxRedirects } = session.capabilities;
  const content = generateScript(filters, { extensions, maxRedirects });
  const { own, active } = await snapshot(session);
  if (readScript(own).status === 'edited' && !opts.force) {
    throw new SieveScriptError('managed_edited', "Plimail's script was edited by hand");
  }
  const plan = planPlacement(active, extensions);
  if (plan.kind === 'conflict') {
    throw new SieveScriptError(
      'active_conflict',
      `"${plan.active}" is the active script and the server cannot include Plimail's script in it`,
      { active: plan.active },
    );
  }
  await check(session, content);
  await ensureSpace(session, PLIMAIL_SCRIPT, content);
  if (plan.kind === 'include') await ensureSpace(session, plan.active, plan.content);
  await session.putScript(PLIMAIL_SCRIPT, content);
  if (plan.kind === 'include') {
    // checked only now: the include needs Plimail's script to exist
    await check(session, plan.content);
    await session.putScript(plan.active, plan.content);
  }
  if (plan.kind === 'activate') await session.setActive(PLIMAIL_SCRIPT);
  return plan.kind === 'active' || plan.kind === 'activate'
    ? { placement: 'active', active: PLIMAIL_SCRIPT }
    : { placement: 'included', active: plan.active };
}

/**
 * Stops what Plimail runs on the server, its filters and its reply, and leaves the user's own script as it was:
 * Plimail's script is no longer the active one, or the active one no longer includes it. The script itself stays
 * stored, so that an account added again finds it. `none`: nothing of Plimail's ran. `kept`: the user wrote the
 * include and edited Plimail's script by hand, so neither can be changed without losing their work.
 */
export async function stopFilters(session: ManageSieveSession): Promise<'off' | 'none' | 'kept'> {
  const { own, active } = await snapshot(session);
  if (!active) return 'none';
  if (active.name === PLIMAIL_SCRIPT) {
    await session.setActive(null);
    return 'off';
  }
  if (!includesPlimail(active.content)) return 'none';
  const without = removeInclude(active.content);
  if (without !== null) {
    await session.putScript(active.name, without);
    return 'off';
  }
  if (readScript(own).status === 'edited') return 'kept';
  const { sieve: extensions, maxRedirects } = session.capabilities;
  await session.putScript(
    PLIMAIL_SCRIPT,
    generateScript({ rules: [], vacation: null }, { extensions, maxRedirects }),
  );
  return 'off';
}
