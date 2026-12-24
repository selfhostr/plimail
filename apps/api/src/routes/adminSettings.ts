// Admin settings, invites and system email (specs/api/admin.md), plus the admin OIDC routes, V1.1-empty
// (backups: routes/adminBackup.ts). Every route is behind the admin guard, which re-reads `users.is_admin`.
import { randomBytes } from 'node:crypto';
import { adminRoutes } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { isSmtpDisabledError } from '@plimail/smtp';
import { sameHost, validateHost } from '../accounts/hosts.ts';
import { reopenAfterPolicyChange } from '../accounts/policyChange.ts';
import { logAdminChange } from '../auth/adminAudit.ts';
import { unconfirmedAdmin } from '../auth/adminConfirmation.ts';
import { type StoredSystemEmail, SystemEmailNotConfigured } from '../auth/mailer.ts';
import { readSetting } from '../auth/settings.ts';
import type { Api, RouteOptions } from '../route.ts';
import { byId, type Ctx, loose, sendingOff, str, UUID_RE } from './helpers.ts';

const ADMIN: RouteOptions = { guard: 'admin' };

/** What GET /system-email shows instead of the stored password. */
export const PASSWORD_PLACEHOLDER = '••••••••';
const INVITE_DAYS = 7;
/** What the page offers; anything else gets the default. */
const INVITE_DAYS_ALLOWED: readonly number[] = [1, 3, 7, 30];
const CSS_MAX = 50_000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SSO_UNAVAILABLE = 'Single sign-on is not available on this server.';
export const BACKUP_MAIL_REFUSED =
  'backup_include_mail cannot be turned on: backups never include mail, which stays on the IMAP server';

/** `parseInt(v) || fallback`, as the old backend read paging numbers. */
function pageNumber(v: unknown, fallback: number): number {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isNaN(n) || n === 0 ? fallback : n;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** Ends with a 400 `{ error }` from inside the settings walk. */
class Refused extends Error {}

/** The invite mail. The link is the only thing the reader needs. */
function inviteMail(link: string, days: number) {
  const expiry = `This invite expires in ${days} day${days > 1 ? 's' : ''} and can only be used once.`;
  return {
    subject: "You've been invited to Plimail",
    text: `You've been invited to join Plimail.\n\nCreate your account with this link:\n${link}\n\n${expiry}`,
    html: [
      '<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1a1a1a">',
      '<h2 style="font-size:18px;margin:0 0 12px">You have been invited to Plimail</h2>',
      '<p style="line-height:1.5;margin:0 0 20px">Create your account with the button below.</p>',
      `<p><a href="${link}" style="display:inline-block;padding:10px 20px;background:#4f46e5;color:#fff;text-decoration:none;border-radius:6px">Accept the invite</a></p>`,
      `<p style="color:#777;font-size:12px;margin:20px 0 0">${expiry} If you were not expecting it, ignore this email.</p>`,
      '</div>',
    ].join(''),
  };
}

/** The settings that decide who gets in and how the servers are reached: a session alone does not change them. */
const CONFIRMED_SETTINGS = [
  'registration_open',
  'api_tokens_enabled',
  'internal_auth_disabled',
  'auth_max_attempts',
  'auth_window_minutes',
  'allow_private_hosts',
  'allow_insecure_tls',
  'allow_nonstandard_ports',
  'mfa_enforcement',
  'mfa_device_trust',
];

/** The `emailError` the admin page shows when the invite mail fails. */
export function inviteEmailError(message: string): string {
  return /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|authentication|535|reject/i.test(message)
    ? 'Mail server error. Check your SMTP account settings.'
    : 'Failed to send invite email.';
}

export function registerAdminSettingsRoutes(api: Api): void {
  const R = byId(adminRoutes);
  const { deps } = api;

  const upsert = async (key: string, value: string) => {
    const now = new Date();
    await deps.db
      .insertInto('system_settings')
      .values({ key, value, updated_at: now })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
      .execute();
  };

  /** What an administrator did to the instance, in the security log: about no user, or about an invited address. */
  const audit = (c: Ctx, type: string, detail?: string, username = '') =>
    logAdminChange(deps, c, type, { id: null, username }, { detail });

  /** Every setting of `updateSettings`; the system email has its own route and event. */
  const settingsNow = async () => {
    const rows = await deps.db
      .selectFrom('system_settings')
      .select(['key', 'value'])
      .where('key', '!=', 'system_email_config')
      .execute();
    return new Map(rows.map((r) => [r.key, r.value]));
  };

  const badId = (c: Ctx, id: string | undefined) =>
    UUID_RE.test(id ?? '') ? null : c.json({ error: 'Invalid id' }, 400);

  // ── Sign-in and connection settings ─────────────────────────────────────

  api.route(
    R['admin.getSettings'],
    async (c) => {
      const rows = await deps.db.selectFrom('system_settings').select(['key', 'value']).execute();
      const settings: Record<string, string> = {};
      for (const row of rows) settings[row.key] = row.value;
      return c.json({ settings });
    },
    ADMIN,
  );

  api.route(
    loose(R['admin.updateSettings']),
    async (c, { body }) => {
      const b = body;
      // Before the first key is saved: they are saved one by one.
      if (CONFIRMED_SETTINGS.some((key) => b[key] !== undefined && b[key] !== null)) {
        const unconfirmed = unconfirmedAdmin(c);
        if (unconfirmed) return unconfirmed;
      }
      const flag = async (key: string) => {
        if (typeof b[key] === 'boolean') await upsert(key, b[key] ? 'true' : 'false');
      };
      const ranged = async (key: string, max: number) => {
        if (b[key] === undefined || b[key] === null) return;
        const n = Number.parseInt(String(b[key]), 10);
        if (!Number.isInteger(n) || n < 1 || n > max)
          throw new Refused(`${key} must be between 1 and ${max}`);
        await upsert(key, String(n));
      };
      const oneOf = async (key: string, allowed: readonly string[], message: string) => {
        if (b[key] === undefined || b[key] === null) return;
        if (typeof b[key] !== 'string' || !allowed.includes(b[key])) throw new Refused(message);
        await upsert(key, b[key]);
      };
      const before = await settingsNow();
      const policyBefore = await deps.mailAccounts.policy.get();
      // Each key is saved on its own, in this order: a refused key keeps the earlier ones (spec).
      try {
        await flag('registration_open');
        await flag('api_tokens_enabled');
        if (typeof b.internal_auth_disabled === 'boolean') {
          // V1 has no SSO provider, so password sign-in can never be turned off.
          if (b.internal_auth_disabled) {
            throw new Refused('Cannot disable password login: no enabled SSO providers are configured.');
          }
          await upsert('internal_auth_disabled', 'false');
        }
        await ranged('auth_max_attempts', 100);
        await ranged('auth_window_minutes', 1440);
        for (const key of ['allow_private_hosts', 'allow_insecure_tls', 'allow_nonstandard_ports']) {
          await flag(key);
        }
        // Kept from the old backend's API, but a backup never holds the mail cache (specs/api/admin.md,
        // "Backup format"): `true` is refused rather than stored as a promise nothing keeps, and `false`
        // drops a row an older version may have saved.
        if (b.backup_include_mail === true) throw new Refused(BACKUP_MAIL_REFUSED);
        if (b.backup_include_mail === false) {
          await deps.db.deleteFrom('system_settings').where('key', '=', 'backup_include_mail').execute();
        }
        await oneOf('mfa_enforcement', ['off', 'required'], 'mfa_enforcement must be "off" or "required"');
        await oneOf(
          'mfa_device_trust',
          ['never', '7d', '30d', 'permanent'],
          'mfa_device_trust must be "never", "7d", "30d", or "permanent"',
        );
        if (b.custom_css !== undefined) {
          if (typeof b.custom_css !== 'string') throw new Refused('custom_css must be a string');
          if (b.custom_css.length > CSS_MAX)
            throw new Refused('custom_css must not exceed 50,000 characters');
          await upsert('custom_css', b.custom_css.replaceAll('\0', ''));
        }
      } catch (err) {
        if (err instanceof Refused) return c.json({ error: err.message }, 400);
        throw err;
      } finally {
        // Sign-in limits are read from the table at each request; the connection policy is cached.
        deps.mailAccounts.policy.invalidate();
        // Also after a refusal: the keys before the refused one are saved. The style sheet only by its name.
        const after = await settingsNow();
        const changes = [...new Set([...before.keys(), ...after.keys()])]
          .filter((key) => Object.hasOwn(b, key) && before.get(key) !== after.get(key))
          .map((key) =>
            key === 'custom_css' ? key : `${key}: ${before.get(key) ?? '-'} → ${after.get(key) ?? '-'}`,
          );
        if (changes.length) await audit(c, 'admin_settings_update', changes.join(', '));
        // In the background: it logs in to every mail server concerned.
        void deps.mailAccounts.policy
          .get()
          .then((after) => reopenAfterPolicyChange(deps, policyBefore, after))
          .catch((err) => deps.log.warn({ err }, 'connection settings not read again'));
      }
      deps.log.info({ admin: c.get('session').data.username, keys: Object.keys(b) }, 'admin settings saved');
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  // ── Invites ─────────────────────────────────────────────────────────────

  api.route(
    R['admin.listInvites'],
    async (c, { query }) => {
      const limit = Math.max(Math.min(pageNumber(query.limit, 100), 200), 1);
      const offset = Math.max(pageNumber(query.offset, 0), 0);
      const [rows, total] = await Promise.all([
        deps.db
          .selectFrom('invites as i')
          .leftJoin('users as u', 'u.id', 'i.used_by')
          .select([
            'i.id',
            'i.email',
            'i.token',
            'i.created_at',
            'i.expires_at',
            'i.used_at',
            'u.username as used_by_username',
          ])
          .orderBy('i.created_at', 'desc')
          .limit(limit)
          .offset(offset)
          .execute(),
        deps.db
          .selectFrom('invites')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow(),
      ]);
      return c.json({
        invites: rows.map((r) => ({
          id: r.id,
          email: r.email,
          token: r.token,
          created_at: iso(r.created_at) ?? '',
          expires_at: r.expires_at.toISOString(),
          used_at: iso(r.used_at),
          used_by_username: r.used_by_username ?? null,
        })),
        total: Number(total.n),
      });
    },
    ADMIN,
  );

  api.route(
    loose(R['admin.createInvite']),
    async (c, { body }) => {
      const raw = typeof body.email === 'string' ? body.email.trim() : '';
      if (!EMAIL_RE.test(raw)) return c.json({ error: 'Valid email address required' }, 400);
      // Checked before inserting: the old backend inserted first and kept an invite nobody could use.
      const appUrl = deps.config.appUrl;
      if (!appUrl) {
        return c.json({ error: 'APP_URL is not configured, set it in .env before sending invites.' }, 500);
      }
      const token = randomBytes(32).toString('hex');
      const days = INVITE_DAYS_ALLOWED.find((d) => d === body.expiresInDays) ?? INVITE_DAYS;
      await deps.db
        .insertInto('invites')
        .values({
          email: raw.toLowerCase(),
          token,
          created_by: c.get('userId'),
          expires_at: new Date(deps.auth.now() + days * 24 * 60 * 60 * 1000),
        })
        .execute();
      await audit(c, 'admin_invite_create', `${days} d`, raw.toLowerCase());
      const inviteUrl = `${appUrl.replace(/\/+$/, '')}/register?invite=${token}`;
      let emailSent = false;
      let emailError: string | null = null;
      try {
        await deps.auth.mailer.send(
          { to: raw, ...inviteMail(inviteUrl, days) },
          { fallbackUserId: c.get('userId') },
        );
        emailSent = true;
      } catch (err) {
        if (isSmtpDisabledError(err)) {
          // The invite and its link stand; the admin hands the link over another way.
          emailError = err.message;
        } else if (!(err instanceof SystemEmailNotConfigured)) {
          deps.log.warn({ err }, 'invite email not sent');
          emailError = inviteEmailError(String((err as Error).message ?? err));
        }
      }
      return c.json({ ok: true as const, inviteUrl, emailSent, emailError });
    },
    ADMIN,
  );

  api.route(
    R['admin.deleteInvite'],
    async (c, { params }) => {
      const invalid = badId(c, params.id);
      if (invalid) return invalid;
      const gone = await deps.db
        .deleteFrom('invites')
        .where('id', '=', params.id)
        .returning('email')
        .executeTakeFirst();
      if (gone) await audit(c, 'admin_invite_delete', undefined, gone.email);
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  // ── System email ────────────────────────────────────────────────────────

  const storedSystemEmail = async (): Promise<{ raw: string | undefined; cfg: StoredSystemEmail | null }> => {
    const raw = await readSetting(deps.db, 'system_email_config');
    if (raw === undefined) return { raw, cfg: null };
    try {
      const cfg = JSON.parse(raw) as unknown;
      return { raw, cfg: cfg && typeof cfg === 'object' ? (cfg as StoredSystemEmail) : null };
    } catch {
      return { raw, cfg: null };
    }
  };

  api.route(
    R['admin.getSystemEmail'],
    async (c) => {
      const { cfg } = await storedSystemEmail();
      if (!cfg) return c.json({ config: null });
      return c.json({
        lastFailure: deps.auth.mailer.lastFailure?.() ?? null,
        config: {
          host: str(cfg.host),
          port: Number(cfg.port) || 587,
          tls: cfg.tls || 'STARTTLS',
          user: str(cfg.user),
          pass: cfg.pass ? PASSWORD_PLACEHOLDER : '',
          fromName: str(cfg.fromName),
          fromEmail: str(cfg.fromEmail),
        },
      });
    },
    ADMIN,
  );

  api.route(
    loose(R['admin.saveSystemEmail']),
    async (c, { body }) => {
      const host = str(body.host).trim();
      const user = str(body.user).trim();
      if (!body.host || !body.user || !host || !user) {
        return c.json({ error: 'SMTP host and username are required' }, 400);
      }
      // This server reads the reset links and sign-in codes of everyone.
      const unconfirmed = unconfirmedAdmin(c);
      if (unconfirmed) return unconfirmed;
      const policy = await deps.mailAccounts.policy.get();
      const hostError = await validateHost(host, deps.mailAccounts.resolveHost, {
        allowPrivate: policy.allowPrivateHosts,
      });
      if (hostError) return c.json({ error: hostError }, 400);
      const pass = typeof body.pass === 'string' ? body.pass : '';
      const keep = !pass || pass === PASSWORD_PLACEHOLDER;
      const port = Number.parseInt(str(body.port), 10) || 587;
      const previous = (await storedSystemEmail()).cfg;
      // The form has no such field: what an older version stored stays, and is no change of server.
      const tls = str(body.tls) || previous?.tls || 'STARTTLS';
      const stored = keep ? previous : null;
      // The stored password only ever goes where it was typed for: another server, user or encryption asks for it.
      if (
        stored?.pass &&
        !(
          sameHost(host, stored.host) &&
          port === (Number(stored.port) || 587) &&
          user === str(stored.user).trim() &&
          tls === (stored.tls || 'STARTTLS')
        )
      ) {
        return c.json(
          { error: 'Enter the SMTP password again to change the server.', code: 'password_required' },
          400,
        );
      }
      const cfg: StoredSystemEmail = {
        host,
        port,
        tls,
        user,
        pass: keep ? (stored?.pass ?? null) : encrypt(pass, deps.config.encryptionKey),
        fromName: str(body.fromName).trim() || 'Plimail',
        fromEmail: str(body.fromEmail).trim() || user,
      };
      await upsert('system_email_config', JSON.stringify(cfg));
      // What failed was about the configuration just replaced.
      deps.auth.mailer.clearFailure?.();
      const at = (s: StoredSystemEmail) => `${str(s.host)}:${Number(s.port) || 587}`;
      const moved = previous && at(previous) !== at(cfg) ? `${at(previous)} → ` : '';
      await audit(c, 'admin_system_email_update', `${moved}${at(cfg)}, ${user}`);
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  api.route(
    R['admin.testSystemEmail'],
    async (c) => {
      const off = sendingOff(c);
      if (off) return off;
      const { raw, cfg } = await storedSystemEmail();
      if (raw === undefined) return c.json({ error: 'No system email configured' }, 400);
      if (!cfg) return c.json({ error: 'Corrupted system email config' }, 500);
      if (!cfg.pass) {
        return c.json({ error: 'No password stored, save the configuration first' }, 400);
      }
      try {
        await deps.auth.mailer.verify();
      } catch (err) {
        if (err instanceof SystemEmailNotConfigured) {
          return c.json({ error: 'No password stored, save the configuration first' }, 400);
        }
        return c.json({ error: String((err as Error).message ?? err) }, 400);
      }
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  api.route(
    R['admin.deleteSystemEmail'],
    async (c) => {
      const unconfirmed = unconfirmedAdmin(c);
      if (unconfirmed) return unconfirmed;
      await deps.db.deleteFrom('system_settings').where('key', '=', 'system_email_config').execute();
      deps.auth.mailer.clearFailure?.();
      await audit(c, 'admin_system_email_delete');
      return c.json({ ok: true as const });
    },
    ADMIN,
  );

  // ── V1.1-empty: single sign-on providers ────────────────────

  api.route(R['admin.listOidcProviders'], (c) => c.json({ providers: [] }), ADMIN);
  api.route(R['admin.createOidcProvider'], (c) => c.json({ error: SSO_UNAVAILABLE }, 400), ADMIN);
  for (const id of ['admin.updateOidcProvider', 'admin.deleteOidcProvider'] as const) {
    api.route(
      R[id],
      (c, { params }) => badId(c, params.id) ?? c.json({ error: 'Provider not found' }, 404),
      ADMIN,
    );
  }
}
