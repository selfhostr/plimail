// deploy/shadow/compose.yml must turn every shadow guard on in the api service, with a value the guards read
// as on (fail-closed): a guard missing there lets a shadow night write to real mailboxes, calendars,
// address books or Sieve scripts.
import { readFileSync } from 'node:fs';
import { CALDAV_READ_ONLY_BOOT_LINE } from '@plimail/calendar';
import { SMTP_DISABLED_BOOT_LINE } from '@plimail/smtp';
import { describe, expect, it } from 'vitest';
import { CARDDAV_READ_ONLY_BOOT_LINE } from './addressBooks/readOnly.ts';
import { runConfigCheck, SHADOW_GUARD_VARIABLES, shadowIssues } from './bootConfig.ts';
import { shadowGuardLines } from './bootGuards.ts';
import { OAUTH_REFRESH_DISABLED_BOOT_LINE } from './oauth/tokens.ts';
import { PUSH_DISABLED_BOOT_LINE } from './push/guard.ts';
import { SIEVE_READ_ONLY_BOOT_LINE } from './sieve/readOnly.ts';

const composeFile = new URL('../../../deploy/shadow/compose.yml', import.meta.url);

/**
 * The `environment` map of one service, read from the compose file without a YAML library: the file
 * uses block mappings only (`KEY: value`), comments and quoted scalars.
 */
function serviceEnvironment(text: string, service: string): Record<string, string> {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `  ${service}:` || l.startsWith(`  ${service}: `));
  if (start < 0) throw new Error(`no service ${service}`);
  const env: Record<string, string> = {};
  let inEnv = false;
  let envIndent = 0;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) || /^ {2}\S/.test(line)) break; // next top-level key or next service
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (/^ {4}environment:\s*$/.test(line)) {
      inEnv = true;
      envIndent = 6;
      continue;
    }
    if (inEnv && indent < envIndent) inEnv = false;
    if (!inEnv) continue;
    const m = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!m) throw new Error(`unreadable environment line: ${line}`);
    const [, key, raw] = m as unknown as [string, string, string];
    env[key] = raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return env;
}

describe('deploy/shadow/compose.yml', () => {
  const env = serviceEnvironment(readFileSync(composeFile, 'utf8'), 'api');

  it('keeps the IMAP load small by default: one IDLE account per host, a sync every 300 s at most', () => {
    // compose interpolation `${NAME:-default}`: the default applies when .env leaves NAME empty or unset
    const fallback = (name: string) => /^\$\{[A-Z_]+:-(\d+)\}$/.exec(env[name] ?? '')?.[1];
    expect(fallback('IMAP_MAX_PERSISTENT_PER_HOST')).toBe('1');
    expect(fallback('IMAP_SYNC_INTERVAL_FLOOR_SECONDS')).toBe('300');
  });

  it('sets every shadow guard to 1 in the api service', () => {
    for (const name of SHADOW_GUARD_VARIABLES) expect(env[name], name).toBe('1');
    expect(shadowIssues(env)).toEqual([]);
  });

  it('turns on every guard that has a boot line', () => {
    expect(new Set(shadowGuardLines(env))).toEqual(
      new Set([
        SMTP_DISABLED_BOOT_LINE,
        CALDAV_READ_ONLY_BOOT_LINE,
        CARDDAV_READ_ONLY_BOOT_LINE,
        OAUTH_REFRESH_DISABLED_BOOT_LINE,
        PUSH_DISABLED_BOOT_LINE,
        SIEVE_READ_ONLY_BOOT_LINE,
      ]),
    );
  });

  it('passes --check-config=shadow with its guards', () => {
    const base = {
      SESSION_SECRET: 's'.repeat(40),
      ENCRYPTION_KEY: 'ab'.repeat(32),
      DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x',
      NODE_ENV: 'production',
      APP_URL: 'http://127.0.0.1:8098',
    };
    const guards = Object.fromEntries(SHADOW_GUARD_VARIABLES.map((name) => [name, env[name]]));
    const err: string[] = [];
    const code = runConfigCheck(
      { ...base, ...guards },
      { stdout: () => {}, stderr: (l) => void err.push(l) },
      'shadow',
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
  });
});

describe('serviceEnvironment', () => {
  it('reads quoted, unquoted and commented values of one service only', () => {
    const text = [
      'services:',
      '  db:',
      '    environment:',
      '      OTHER: "1"',
      '  api:',
      '    image: x',
      '    environment:',
      '      # a comment',
      '      A: "1"',
      "      B: '0'",
      '      C: ${X:?y}',
      '    restart: always',
      '  next:',
      '    environment:',
      '      D: "1"',
    ].join('\n');
    expect(serviceEnvironment(text, 'api')).toEqual({ A: '1', B: '0', C: '${X:?y}' });
  });
});
