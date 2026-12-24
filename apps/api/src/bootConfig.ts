// Every configuration rule the server enforces before it starts, in one place: `main.ts` runs it at boot
// and `--check-config` runs it alone, so the two cannot drift. Nothing here opens the database, the
// network or the mail engine.
import { type Config, ConfigError, parseConfig } from '@plimail/core';
import { loadPushRelay, loadVapid, type PushRelay } from '@plimail/push';
import { type AiConfig, aiConfigFromEnv } from './ai/config.ts';
import { shadowGuardLines } from './bootGuards.ts';
import { ApiConfigError, apiConfigFromEnv, envFlag } from './config.ts';
import type { ApiConfig } from './env.ts';
import { optionalFindings, secretFindings } from './envChecks.ts';
import { unknownEnvWarnings } from './knownEnv.ts';
import { type OAuthClients, oauthClientsFromEnv } from './oauth/tokens.ts';
import { type SystemInfo, systemInfoFromEnv } from './systemInfo.ts';

export type BootConfig = {
  config: Config;
  api: ApiConfig;
  system: SystemInfo;
  /** OAuth clients from the environment (the Settings page values in the database come later). */
  oauth: OAuthClients;
  /**
   * The push relay, validated: null when push is off (no VAPID pair) or no relay is set. The engine wiring
   * takes it from here instead of calling `loadPushRelay` again.
   */
  pushRelay: PushRelay | null;
  /** One boot line per shadow-run safeguard that is on. */
  shadowGuards: string[];
  /** The AI assistant's providers and limits (`AI_*`); no provider: off. */
  ai: AiConfig;
  /**
   * What is valid but worth a word: a switch read by its old rule, a weak secret outside production. The boot
   * logs them, `--check-config` prints them as `warning:` lines. Never values.
   */
  warnings: string[];
};

/** Thrown by `readBootConfig` with every problem found, never with a value. */
export class BootConfigError extends Error {
  override name = 'BootConfigError';
  readonly issues: string[];
  /** The warnings of the same run (see `BootConfig.warnings`). */
  readonly warnings: string[];
  constructor(issues: string[], warnings: string[] = []) {
    super(`Invalid configuration:\n${issues.map((l) => `  - ${l}`).join('\n')}`);
    this.issues = issues;
    this.warnings = warnings;
  }
}

export const APP_URL_REQUIRED =
  'APP_URL must be set in production: the WebSocket refuses browsers without it';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Reads and validates the whole configuration. Every rule runs even when an earlier one failed, so one
 * run lists every problem. Throws a BootConfigError; messages name variables, never their values.
 */
export function readBootConfig(env: Record<string, string | undefined>): BootConfig {
  const issues: string[] = [];
  let config: Config | undefined;
  try {
    config = parseConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    // parseConfig lists its problems as "  - VAR: message" lines under a heading.
    for (const line of err.message.split('\n').slice(1)) issues.push(line.replace(/^\s*-\s*/, ''));
  }
  let api: ApiConfig | undefined;
  try {
    api = apiConfigFromEnv(env, config?.sessionSecret ?? '', config?.encryptionKey ?? '');
  } catch (err) {
    if (err instanceof ApiConfigError) issues.push(...err.issues);
    else issues.push(message(err));
  }
  // Read from the environment the way apiConfigFromEnv does, so it is reported even when that one threw.
  if (env.NODE_ENV === 'production' && !env.APP_URL?.trim()) issues.push(APP_URL_REQUIRED);
  let system: SystemInfo | undefined;
  try {
    system = systemInfoFromEnv(env);
  } catch (err) {
    issues.push(message(err));
  }
  // The relay is read only when push is on, like the boot: a relay without VAPID keys is never used.
  let pushRelay: PushRelay | null = null;
  if (loadVapid(env)) {
    try {
      pushRelay = loadPushRelay(env);
    } catch (err) {
      // `new URL` would put the value in its message: name the variable instead.
      issues.push(err instanceof TypeError ? 'PUSH_RELAY_URL must be a valid https URL' : message(err));
    }
  }
  let ai: AiConfig | undefined;
  try {
    ai = aiConfigFromEnv(env);
  } catch (err) {
    issues.push(message(err));
  }
  const warnings: string[] = [];
  const optional = optionalFindings(env);
  issues.push(...optional.issues);
  warnings.push(...optional.warnings);
  // Only once the secrets have the right form, so a short secret is not reported twice.
  if (config) {
    const secrets = secretFindings(env, env.NODE_ENV === 'production');
    issues.push(...secrets.issues);
    warnings.push(...secrets.warnings);
  }
  if (api?.appUrl?.startsWith('https:') && api.trustProxyHops === 0) {
    warnings.push(
      'TRUST_PROXY_HOPS=0 with an https APP_URL: X-Forwarded-Proto is not read, so Strict-Transport-Security is never sent and every visitor counts as the proxy; set it to the number of proxies in front of Plimail (usually 1)',
    );
  }
  const oauth = oauthClientsFromEnv(env);
  const shadowGuards = shadowGuardLines(env);
  if (issues.length > 0 || !config || !api || !system || !ai) throw new BootConfigError(issues, warnings);
  return { config, api, system, oauth, pushRelay, shadowGuards, ai, warnings };
}

/** The shadow-run safeguards, in the order of `the cutover gates`. Every one fails closed. */
export const SHADOW_GUARD_VARIABLES = [
  'IMAP_READ_ONLY',
  'SMTP_DISABLED',
  'CALDAV_READ_ONLY',
  'PUSH_DISABLED',
  'OAUTH_REFRESH_DISABLED',
  'SIEVE_READ_ONLY',
  'CARDDAV_READ_ONLY',
] as const;

/** The rule every guard uses: on for any value but empty, `0` or `false` (case and spaces ignored). */
const guardOn = (raw: string | undefined) => {
  const v = raw?.trim().toLowerCase();
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
};

export const HEALTH_TOKEN_MISSING =
  'HEALTH_TOKEN is not set: the switch reads the /api/health detail with it (e.g. `openssl rand -hex 32`)';

/**
 * What a valid configuration may still have that must not reach the switch to production: a shadow guard
 * left on, or no `HEALTH_TOKEN`. The boot lines of `shadowGuardLines` come first; a guard that is on without a
 * line of its own (`IMAP_READ_ONLY`, logged by the engine, or one this image has no code for yet) is named.
 * Values are never printed.
 */
export function cutoverIssues(env: Record<string, string | undefined>): string[] {
  const unset = 'shadow guard, unset it before the switch';
  const lines = shadowGuardLines(env);
  const issues = lines.map((line) => `${line} (${unset})`);
  for (const name of SHADOW_GUARD_VARIABLES) {
    if (guardOn(env[name]) && !lines.some((line) => line.startsWith(`${name}:`))) {
      issues.push(`${name} is on (${unset})`);
    }
  }
  if (!env.HEALTH_TOKEN?.trim()) issues.push(HEALTH_TOKEN_MISSING);
  return issues;
}

/**
 * What a shadow run must have on top of a valid configuration: every guard of
 * `SHADOW_GUARD_VARIABLES` on. One line per guard that is off; values are never printed.
 */
export function shadowIssues(env: Record<string, string | undefined>): string[] {
  return SHADOW_GUARD_VARIABLES.filter((name) => !guardOn(env[name])).map(
    (name) => `${name} is off: a shadow run needs every guard on (set it to 1)`,
  );
}

/**
 * `start`: the checks of a start, the cutover items as warnings. `cutover`: the cutover items fail too.
 * `shadow`: every shadow guard must be on. `schema`: the checks of a start, then the database is opened read
 * only and its schema level checked (`runSchemaCheck` in baseline.ts, the only mode that connects).
 * `invalid`: an unknown `--check-config=` value, refused rather than read as a normal start.
 */
export type ConfigCheckMode = 'start' | 'cutover' | 'shadow' | 'schema' | 'invalid';

/**
 * `--check-config`, `--check-config=cutover`, `--check-config=shadow` or `--check-config=schema` on the command
 * line, or `PLIMAIL_CHECK_CONFIG` set to `1`, `true`, `cutover`, `shadow` or `schema`. Null for a normal start.
 */
export function configCheckRequested(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): ConfigCheckMode | null {
  for (const arg of argv.slice(2)) {
    if (arg === '--check-config') return 'start';
    if (arg === '--check-config=cutover') return 'cutover';
    if (arg === '--check-config=shadow') return 'shadow';
    if (arg === '--check-config=schema') return 'schema';
    if (arg.startsWith('--check-config=')) return 'invalid';
  }
  const named = env.PLIMAIL_CHECK_CONFIG?.trim().toLowerCase();
  if (named === 'cutover' || named === 'shadow' || named === 'schema') return named;
  return envFlag(env.PLIMAIL_CHECK_CONFIG) ? 'start' : null;
}

export const CHECK_CONFIG_USAGE =
  'Unknown --check-config mode: use --check-config, --check-config=cutover, --check-config=shadow or --check-config=schema';

/**
 * The config check. `config ok` as the last line on stdout and 0, or the problems on stderr and 1. In
 * `start` mode a shadow guard left on or a missing `HEALTH_TOKEN` is a `warning:` line on stderr; in
 * `cutover` mode it fails the check. In `shadow` mode a guard that is off fails the check (the guards being
 * on is the point, so they are not warned about). `schema` mode checks as `start` does (main.ts then reads the
 * database). Opens nothing. Variables that look like typos
 * (`unknownEnvWarnings`) and the warnings of `readBootConfig` are `warning:` lines on stderr too and never change
 * the exit code.
 */
export function runConfigCheck(
  env: Record<string, string | undefined>,
  out: { stdout(line: string): void; stderr(line: string): void },
  mode: ConfigCheckMode = 'start',
): 0 | 1 {
  if (mode === 'invalid') {
    out.stderr(CHECK_CONFIG_USAGE);
    return 1;
  }
  for (const w of unknownEnvWarnings(env)) out.stderr(`warning: ${w}`);
  let failed = false;
  try {
    for (const w of readBootConfig(env).warnings) out.stderr(`warning: ${w}`);
  } catch (err) {
    if (!(err instanceof BootConfigError)) throw err;
    for (const w of err.warnings) out.stderr(`warning: ${w}`);
    out.stderr(err.message);
    failed = true;
  }
  if (mode === 'shadow') {
    const shadow = shadowIssues(env);
    if (shadow.length > 0) {
      out.stderr(`Not ready for a shadow run:\n${shadow.map((l) => `  - ${l}`).join('\n')}`);
      failed = true;
    }
    if (failed) return 1;
    out.stdout('config ok');
    return 0;
  }
  const cutover = cutoverIssues(env);
  if (mode === 'cutover' && cutover.length > 0) {
    out.stderr(`Not ready for the cutover:\n${cutover.map((l) => `  - ${l}`).join('\n')}`);
    failed = true;
  } else {
    for (const line of cutover) out.stderr(`warning: ${line}`);
  }
  if (failed) return 1;
  out.stdout('config ok');
  return 0;
}
