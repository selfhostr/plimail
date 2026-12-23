// Field rules of the accounts API: header injection, icon, automatic Cc and Bcc, password and host.
import { sameHost } from './hosts.ts';

/** CR, LF and NUL end up in message headers. */
export function hasHeaderInjectionChars(value: unknown): boolean {
  return typeof value === 'string' && /[\r\n\0]/.test(value);
}

const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' });
// One emoji sequence: a flag, a keycap, a tag flag (Scotland, Wales), or an emoji with an optional skin
// tone joined by ZWJ to more of the same. A grapheme count alone lets in letters under combining marks.
const EMOJI =
  /^(?:\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|(?!\p{Regional_Indicator})(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}️)\p{Emoji_Modifier}?(?:‍\p{Extended_Pictographic}️?\p{Emoji_Modifier}?)*)$/u;

export type IconResult = { value: string | null; error?: undefined } | { error: string; value?: undefined };

/** Exactly one emoji, or null (null, undefined, empty and blank all mean none). */
export function normalizeAccountIcon(icon: unknown): IconResult {
  if (icon === null || icon === undefined) return { value: null };
  if (typeof icon !== 'string') return { error: 'icon must be a string' };
  const value = icon.trim();
  if (!value) return { value: null };
  if (value.length > 32 || [...GRAPHEMES.segment(value)].length !== 1 || !EMOJI.test(value)) {
    return { error: 'icon must be a single emoji' };
  }
  return { value };
}

/** Thrown with a user-facing message; the routes answer it as a 400. */
export class ValidationError extends Error {
  override name = 'ValidationError';
}

const BARE_ADDRESS = /^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/;
const MAX_ADDRESS_LENGTH = 254;

/** Bare addresses only: trimmed, deduplicated (case-insensitive, first spelling kept), at most `max`. */
export function normalizeAddressList(value: unknown, label: string, max = 10): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError(`${label} must be a list of email addresses`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [i, entry] of value.entries()) {
    if (typeof entry !== 'string') throw new ValidationError(`${label}: entry ${i + 1} is not a string`);
    const address = entry.trim();
    if (!address) continue;
    if (address.length > MAX_ADDRESS_LENGTH) {
      throw new ValidationError(
        `${label}: the address starting ${JSON.stringify(address.slice(0, 40))} is longer than ${MAX_ADDRESS_LENGTH} characters`,
      );
    }
    if (/[\r\n\0]/.test(address)) {
      throw new ValidationError(`${label}: ${JSON.stringify(address)} contains invalid characters`);
    }
    if (!BARE_ADDRESS.test(address)) {
      throw new ValidationError(
        `${label}: ${JSON.stringify(address)} is not a single email address (use name@example.com)`,
      );
    }
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(address);
  }
  if (out.length > max) throw new ValidationError(`${label}: at most ${max} addresses are allowed`);
  return out;
}

type HostFields = { imap_host?: unknown; smtp_host?: unknown; auth_pass?: unknown; smtp_auth_pass?: unknown };

/**
 * A new IMAP or SMTP host gets the password the account logs in with there, so that password has to be
 * in the request: a session alone must not be able to move the stored one to a server it controls.
 * Returns the password that is missing, or null.
 */
export function passwordMissingForNewHost(
  stored: { imap_host: string | null; smtp_host: string | null; smtp_auth_pass: string | null },
  updates: HostFields,
): 'imap' | 'smtp' | null {
  const typed = (v: unknown) => typeof v === 'string' && v !== '';
  if ('imap_host' in updates && !sameHost(updates.imap_host, stored.imap_host) && !typed(updates.auth_pass)) {
    return 'imap';
  }
  if ('smtp_host' in updates && !sameHost(updates.smtp_host, stored.smtp_host)) {
    // SMTP logs in with its own password when one is set and kept, else with the IMAP one.
    const own = 'smtp_auth_pass' in updates ? typed(updates.smtp_auth_pass) : !!stored.smtp_auth_pass;
    if (!typed(own ? updates.smtp_auth_pass : updates.auth_pass)) return own ? 'smtp' : 'imap';
  }
  return null;
}

type StoredConnection = {
  email_address: string;
  imap_host: string | null;
  imap_port: number | null;
  imap_skip_tls_verify: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_tls: string | null;
  auth_user: string | null;
  smtp_auth_user: string | null;
  smtp_auth_pass: string | null;
};

/**
 * The rule for a change made by someone else than the account's owner (specs/api/admin.md#admin-user-accounts),
 * stricter than `passwordMissingForNewHost`: the host, the port, the encryption and the username all count, for
 * IMAP and SMTP, and so does removing the account's own SMTP password (SMTP then signs in with the IMAP one,
 * which would reach an SMTP server set just before). Every stored password the account would sign in with after
 * such a change has to be in the request. Returns the one that is missing, or null.
 */
export function passwordMissingForChange(
  stored: StoredConnection,
  updates: Record<string, unknown>,
): 'imap' | 'smtp' | null {
  const typed = (v: unknown) => typeof v === 'string' && v !== '';
  const text = (v: unknown) => String(v ?? '').trim();
  const next = <K extends keyof StoredConnection>(k: K): unknown => (k in updates ? updates[k] : stored[k]);
  // An empty username is the address, an empty SMTP one the IMAP one: only what is sent counts.
  const imapUser = (v: unknown) => text(v) || text(stored.email_address);
  const smtpUser = (own: unknown, imap: unknown) => text(own) || imapUser(imap);

  const userChanged = imapUser(next('auth_user')) !== imapUser(stored.auth_user);
  const imapChanged =
    !sameHost(next('imap_host'), stored.imap_host) ||
    Number(next('imap_port') ?? 993) !== Number(stored.imap_port ?? 993) ||
    Boolean(next('imap_skip_tls_verify')) !== stored.imap_skip_tls_verify;
  const smtpHost = next('smtp_host');
  const smtpUsed = text(smtpHost) !== '' || text(stored.smtp_host) !== '';
  const smtpChanged =
    smtpUsed &&
    (!sameHost(smtpHost, stored.smtp_host) ||
      Number(next('smtp_port') ?? 587) !== Number(stored.smtp_port ?? 587) ||
      text(next('smtp_tls')) !== text(stored.smtp_tls) ||
      smtpUser(next('smtp_auth_user'), next('auth_user')) !==
        smtpUser(stored.smtp_auth_user, stored.auth_user));
  const ownSmtp = !!stored.smtp_auth_pass;
  const ownSmtpRemoved = ownSmtp && 'smtp_auth_pass' in updates && !typed(updates.smtp_auth_pass);

  if (!userChanged && !imapChanged && !smtpChanged && !ownSmtpRemoved) return null;
  if (!typed(updates.auth_pass)) return 'imap';
  // The certificate check is one switch for both servers.
  const smtpAtRisk = smtpChanged || Boolean(next('imap_skip_tls_verify')) !== stored.imap_skip_tls_verify;
  if (smtpAtRisk && ownSmtp && !ownSmtpRemoved && !typed(updates.smtp_auth_pass)) return 'smtp';
  return null;
}
