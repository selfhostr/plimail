// The setup code (specs/api/auth.md#authregister): while the server has no user, whoever signs up becomes its
// administrator, so the first sign-up asks for a code that only someone who can read the server's log has. A server
// that has a user never asks for it nor logs it.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { Database, Logger } from '@plimail/core';

/** Upper case letters and digits without 0, 1, I, L and O, which read alike. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const LENGTH = 12;
/** The shortest `SETUP_CODE`, once spaces and hyphens are left out. */
export const SETUP_CODE_MIN = 8;

/** As typed or configured: the case, the spaces and the hyphens do not matter. */
const plain = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

/** `SETUP_CODE`: a code chosen in advance, for an automated installation. Unset or blank is null. */
export function setupCodeFromEnv(raw: string | undefined): string | null {
  const text = (raw ?? '').trim();
  if (text === '') return null;
  if (plain(text).length < SETUP_CODE_MIN) {
    throw new Error(`SETUP_CODE must be at least ${SETUP_CODE_MIN} characters`);
  }
  return text;
}

/** `ABCD-EFGH-JKMN`: about 59 bits, new at each start. */
export function newSetupCode(): string {
  let code = '';
  for (let i = 0; i < LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return (code.match(/.{4}/g) as string[]).join('-');
}

const digest = (code: string) => createHash('sha256').update(plain(code)).digest();

export function setupCodeMatches(expected: string, given: unknown): boolean {
  return typeof given === 'string' && given.length <= 128 && timingSafeEqual(digest(expected), digest(given));
}

export async function hasNoUser(db: Database): Promise<boolean> {
  return (await db.selectFrom('users').select('id').limit(1).executeTakeFirst()) === undefined;
}

/** At start: tells whoever installs the server which code the first sign-up asks for. One it was given is not echoed. */
export async function announceSetupCode(
  db: Database,
  log: Pick<Logger, 'warn' | 'isLevelEnabled'>,
  code: string,
  configured: boolean,
): Promise<void> {
  if (!(await hasNoUser(db))) return;
  const line = configured
    ? 'This server has no administrator yet: the first account created becomes it. The sign-up page asks for the code set in SETUP_CODE.'
    : `This server has no administrator yet: the first account created becomes it. Setup code to enter on the sign-up page: ${code}`;
  // Nobody could install the server without this line: a LOG_LEVEL that hides warnings does not hide it.
  if (log.isLevelEnabled('warn')) log.warn(line);
  else process.stderr.write(`${line}\n`);
}
