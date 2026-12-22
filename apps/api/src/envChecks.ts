// Checks of the optional variables that other modules read on their own (packages/imap, the favicon
// service, the update check, the on/off switches), and of the quality of the secrets. `readBootConfig` runs
// them, so `--check-config` and the boot refuse what those modules would otherwise drop without a word.
// Messages name variables, never their values.

/** What the checks found: `issues` stop the start, `warnings` are logged and change nothing. */
export type EnvFindings = { issues: string[]; warnings: string[] };

const ON_WORDS = new Set(['1', 'true', 'yes', 'on']);
const OFF_WORDS = new Set(['0', 'false', 'no', 'off']);

/**
 * The one rule for on/off variables: `1`, `true`, `yes` or `on` is on, `0`, `false`, `no` or `off` is off
 * (spaces and case ignored), unset or blank is the default. Anything else is null: refused at boot.
 */
export function parseSwitch(raw: string | undefined): boolean | null | undefined {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '') return undefined;
  if (ON_WORDS.has(v)) return true;
  if (OFF_WORDS.has(v)) return false;
  return null;
}

const failClosed = (raw: string) => {
  const v = raw.trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false';
};
const strict = (raw: string) => raw === '1' || raw === 'true';

/**
 * Every on/off variable with the rule its module still applies (kept for compatibility). A value the module
 * reads differently from `parseSwitch` (`SMTP_DISABLED=off` is on, `ALLOW_PRIVATE_IMAP_HOSTS=yes` is off) is a
 * warning that says how it is read.
 */
const SWITCHES: ReadonlyArray<{
  name: string;
  legacy: (raw: string) => boolean;
  hint: string;
  /** A safeguard: any other value keeps it on as documented, so it is a warning rather than a refusal. */
  safeguard?: true;
}> = [
  { name: 'ALLOW_PRIVATE_IMAP_HOSTS', legacy: strict, hint: 'only 1 or true turn it on' },
  { name: 'ALLOW_NONSTANDARD_PORTS', legacy: strict, hint: 'only 1 or true turn it on' },
  { name: 'PLIMAIL_BODY_BACKFILL', legacy: strict, hint: 'only 1 or true turn it on' },
  {
    name: 'AI_OPENAI_COMPATIBLE_LOCAL',
    legacy: (raw) => {
      const v = raw.trim();
      return v === '1' || v.toLowerCase() === 'true';
    },
    hint: 'only 1 or true turn it on',
  },
  {
    name: 'UPDATE_CHECK_DISABLED',
    legacy: (raw) => /^(1|true|yes|on)$/i.test(raw),
    hint: 'write it without spaces',
  },
  {
    name: 'INVITE_CATCHUP',
    legacy: (raw) => !['0', 'false'].includes(raw.trim().toLowerCase()),
    hint: 'only 0 or false turn it off',
  },
  {
    name: 'PLIMAIL_BODY_INDEX',
    legacy: (raw) => !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase()),
    hint: 'only 0, false, off or no turn it off',
  },
  {
    name: 'PLIMAIL_SEMANTIC',
    legacy: (raw) => !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase()),
    hint: 'only 0, false, off or no turn it off',
  },
  {
    name: 'IMAP_SHARED_CONNECTIONS',
    legacy: (raw) => !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase()),
    hint: 'only 0, false, off or no turn it off',
  },
  ...[
    'SMTP_DISABLED',
    'IMAP_READ_ONLY',
    'CALDAV_READ_ONLY',
    'CARDDAV_READ_ONLY',
    'OAUTH_REFRESH_DISABLED',
    'PUSH_DISABLED',
    'SIEVE_READ_ONLY',
  ].map((name) => ({
    name,
    legacy: failClosed,
    hint: 'a safeguard fails closed: only 0, false or unset turn it off',
    safeguard: true as const,
  })),
];

/**
 * The on/off variables: a value that is no switch word is refused (a safeguard is warned about: it stays on),
 * one read the old way is warned about.
 */
export function switchFindings(env: Record<string, string | undefined>): EnvFindings {
  const out: EnvFindings = { issues: [], warnings: [] };
  for (const { name, legacy, hint, safeguard } of SWITCHES) {
    const raw = env[name];
    const parsed = parseSwitch(raw);
    if (parsed === undefined || raw === undefined) continue;
    if (parsed === null && safeguard) {
      out.warnings.push(`${name} is read as on (${hint}); write 1 to say so`);
      continue;
    }
    if (parsed === null) {
      out.issues.push(`${name} must be 1, true, yes or on, or 0, false, no or off`);
      continue;
    }
    const read = legacy(raw);
    if (read !== parsed) out.warnings.push(`${name} is read as ${read ? 'on' : 'off'} (${hint})`);
  }
  // Besides the switch words, it names a check mode.
  const check = (env.PLIMAIL_CHECK_CONFIG ?? '').trim().toLowerCase();
  if (check !== '' && !['1', 'true', '0', 'false', 'cutover', 'shadow', 'schema'].includes(check)) {
    out.issues.push('PLIMAIL_CHECK_CONFIG must be 1, true, 0, false, cutover, shadow or schema');
  }
  return out;
}

/** The IMAP tuning numbers: unset or blank keeps the default, anything but a non-negative number is refused. */
const NUMBERS: ReadonlyArray<{ name: string; whole: boolean; meaning: string }> = [
  { name: 'IMAP_MAX_PERSISTENT_PER_HOST', whole: true, meaning: 'accounts, 0 for unlimited' },
  { name: 'IMAP_SYNC_INTERVAL_FLOOR_SECONDS', whole: false, meaning: 'seconds, 0 for no floor' },
  { name: 'IMAP_IDLE_PROBE_SECONDS', whole: false, meaning: 'seconds, 0 turns the probe off' },
];

/** `owner/name` of a GitHub repository. */
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The optional variables read outside `readBootConfig`, with the rules their modules expect. */
export function optionalFindings(env: Record<string, string | undefined>): EnvFindings {
  const out = switchFindings(env);
  for (const { name, whole, meaning } of NUMBERS) {
    const text = (env[name] ?? '').trim();
    if (text === '') continue;
    if (!(whole ? /^\d+$/ : /^\d+(\.\d+)?$/).test(text)) {
      out.issues.push(`${name} must be a ${whole ? 'whole' : 'non-negative'} number (${meaning})`);
    }
  }
  const probe = Number((env.IMAP_IDLE_PROBE_SECONDS ?? '').trim());
  if (probe > 0 && probe < 5) out.warnings.push('IMAP_IDLE_PROBE_SECONDS is below 5 and is read as 5');
  const lkPublic = (env.LIVEKIT_PUBLIC_URL ?? '').trim();
  if (/^(ws|http):\/\//i.test(lkPublic)) {
    let host = '';
    try {
      host = new URL(lkPublic).hostname;
    } catch {
      host = '';
    }
    const local =
      host === 'localhost' ||
      host === '[::1]' ||
      /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
      /^(fc|fd)/i.test(host.replace('[', ''));
    if (!local) {
      out.warnings.push(
        'LIVEKIT_PUBLIC_URL is plain ws:// on a public host: calls are not encrypted and a page served over HTTPS cannot use it; use wss://',
      );
    }
  }
  const favicon = (env.PLIMAIL_FAVICON_PROVIDER ?? '').trim();
  if (favicon !== '' && favicon.toLowerCase() !== 'off') {
    let ok = false;
    try {
      ok = favicon.startsWith('https://') && new URL(favicon).protocol === 'https:';
    } catch {
      ok = false;
    }
    if (!ok) out.issues.push('PLIMAIL_FAVICON_PROVIDER must be an https:// URL, or off');
  }
  const repo = (env.UPDATE_CHECK_REPO ?? '').trim();
  if (repo !== '' && !REPO.test(repo)) {
    out.issues.push('UPDATE_CHECK_REPO must be owner/name of a GitHub repository');
  }
  return out;
}

/** Fragments of the placeholders found in examples and tutorials. */
const PLACEHOLDERS = [
  'changeme',
  'change-me',
  'change_me',
  'replaceme',
  'replace-me',
  'placeholder',
  'your-secret',
];

/** Fewer distinct characters than this is no random value (`openssl rand -hex 32` gives about 16). */
const MIN_DISTINCT = 8;

const weak = (value: string) =>
  new Set(value.toLowerCase()).size < MIN_DISTINCT ||
  PLACEHOLDERS.some((p) => value.toLowerCase().includes(p));

/**
 * Secrets that are valid in form but not secret: a key of one repeated character (all zeros), too few
 * distinct characters, a placeholder, or the same value for two secrets. Issues in production (`NODE_ENV`),
 * warnings elsewhere so tests and development keep simple values. Runs on values that passed the format
 * checks; never prints them.
 */
export function secretFindings(env: Record<string, string | undefined>, production: boolean): EnvFindings {
  const found: string[] = [];
  const advice = 'generate one with openssl rand -hex 32';
  const session = env.SESSION_SECRET ?? '';
  const key = (env.ENCRYPTION_KEY ?? '').toLowerCase();
  if (key !== '' && /^(.)\1*$/.test(key)) {
    found.push(`ENCRYPTION_KEY is one repeated character (an all-zero key, for instance): ${advice}`);
  } else if (key !== '' && weak(key)) {
    found.push(`ENCRYPTION_KEY is not a random value: ${advice}`);
  }
  if (session !== '' && weak(session)) found.push(`SESSION_SECRET is not a random value: ${advice}`);
  if (session !== '' && key !== '' && session.toLowerCase() === key) {
    found.push(`SESSION_SECRET and ENCRYPTION_KEY are the same value: give each its own (${advice})`);
  }
  const livekit = (env.LIVEKIT_API_SECRET ?? '').trim();
  if (livekit !== '' && weak(livekit)) found.push(`LIVEKIT_API_SECRET is not a random value: ${advice}`);
  for (const name of ['HEALTH_TOKEN', 'PUSH_RELAY_TOKEN', 'LIVEKIT_API_SECRET']) {
    const value = (env[name] ?? '').trim().toLowerCase();
    if (value === '') continue;
    if (value === session.toLowerCase() || value === key) {
      found.push(
        `${name} is the same value as SESSION_SECRET or ENCRYPTION_KEY: give it its own (${advice})`,
      );
    }
  }
  return production ? { issues: found, warnings: [] } : { issues: [], warnings: found };
}
