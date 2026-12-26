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
/** The longest code read, as typed: a longer `SETUP_CODE` could never be entered. */
export const SETUP_CODE_MAX = 128;

/** As typed or configured: the case, the spaces and the hyphens do not matter. */
const plain = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

/** `SETUP_CODE`: a code chosen in advance, for an automated installation. Unset or blank is null. */
export function setupCodeFromEnv(raw: string | undefined): string | null {
  const text = (raw ?? '').trim();
  if (text === '') return null;
  if (plain(text).length < SETUP_CODE_MIN || text.length > SETUP_CODE_MAX) {
    throw new Error(`SETUP_CODE must be ${SETUP_CODE_MIN} to ${SETUP_CODE_MAX} characters`);
  }
  return text;
}

/** `ABCD-EFGH-JKMN`: about 59 bits. */
export function newSetupCode(): string {
  let code = '';
  for (let i = 0; i < LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return (code.match(/.{4}/g) as string[]).join('-');
}

const digest = (code: string) => createHash('sha256').update(plain(code)).digest();

type Log = Pick<Logger, 'warn' | 'isLevelEnabled'>;

/** The code of this process: `SETUP_CODE`, or one of its own that dies with the account it made. */
export class SetupCode {
  private code: string;
  private written = false;
  private readonly configured: boolean;

  constructor(configured: string | null) {
    this.configured = configured !== null;
    this.code = configured ?? newSetupCode();
  }

  matches(given: unknown): boolean {
    return (
      typeof given === 'string' &&
      given.length <= SETUP_CODE_MAX &&
      timingSafeEqual(digest(this.code), digest(given))
    );
  }

  /**
   * Tells whoever installs the server which code the first sign-up asks for, once for each code. Only to be called
   * while there is no user. A code the server was given is not echoed.
   */
  tell(log: Log): void {
    if (this.written) return;
    this.written = true;
    const line = `This server has no administrator yet: the first account created becomes it. ${
      this.configured
        ? 'Setup code: the one set in SETUP_CODE.'
        : `Setup code to enter on the sign-up page: ${this.code}`
    }`;
    // Nobody could install the server without this line: a LOG_LEVEL that hides warnings does not hide it.
    if (log.isLevelEnabled('warn')) log.warn(line);
    else process.stderr.write(`${line}\n`);
  }

  /** The first account is made. A server emptied later asks for another code, written then. */
  used(): void {
    if (this.configured) return;
    this.code = newSetupCode();
    this.written = false;
  }
}

export async function hasNoUser(db: Database): Promise<boolean> {
  return (await db.selectFrom('users').select('id').limit(1).executeTakeFirst()) === undefined;
}

/** At start. */
export async function announceSetupCode(db: Database, log: Log, code: SetupCode): Promise<void> {
  if (await hasNoUser(db)) code.tell(log);
}
