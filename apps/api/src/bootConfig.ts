// Every configuration rule the server enforces before it starts, in one place: `main.ts` runs it at boot
// and `--check-config` runs it alone, so the two cannot drift. Nothing here opens the database, the
// network or the mail engine.
import { type Config, ConfigError, parseConfig } from '@plimail/core';
import { loadPushRelay, loadVapid, type PushRelay } from '@plimail/push';
import { type AiConfig, aiConfigFromEnv } from './ai/config.ts';
import { shadowGuardLines } from './bootGuards.ts';
import { apiConfigFromEnv, envFlag } from './config.ts';
import type { ApiConfig } from './env.ts';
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
};

/** Thrown by `readBootConfig` with every problem found, never with a value. */
export class BootConfigError extends Error {
  override name = 'BootConfigError';
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid configuration:\n${issues.map((l) => `  - ${l}`).join('\n')}`);
    this.issues = issues;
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
    if (api.production && !api.appUrl) issues.push(APP_URL_REQUIRED);
  } catch (err) {
    issues.push(message(err));
  }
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
  const oauth = oauthClientsFromEnv(env);
  const shadowGuards = shadowGuardLines(env);
  if (issues.length > 0 || !config || !api || !system || !ai) throw new BootConfigError(issues);
  return { config, api, system, oauth, pushRelay, shadowGuards, ai };
}

/** `--check-config` on the command line, or `PLIMAIL_CHECK_CONFIG` set to `1` or `true`. */
export function configCheckRequested(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): boolean {
  return argv.slice(2).includes('--check-config') || envFlag(env.PLIMAIL_CHECK_CONFIG);
}

/**
 * The config check: `config ok` on stdout and 0, or the problems on stderr and 1. Opens nothing.
 */
export function runConfigCheck(
  env: Record<string, string | undefined>,
  out: { stdout(line: string): void; stderr(line: string): void },
): 0 | 1 {
  try {
    readBootConfig(env);
  } catch (err) {
    if (!(err instanceof BootConfigError)) throw err;
    out.stderr(err.message);
    return 1;
  }
  out.stdout('config ok');
  return 0;
}
