// Connection test of account settings that are not saved (specs/api/accounts.md#accountstest): one IMAP
// login and one SMTP AUTH, each closed at once, nothing written. The engine's Connector is not exported by
// @plimail/imap, so the IMAP side is opened here with the same rules: the host is resolved once, every
// address is checked against core's blocked ranges, and the client connects to a checked address (the
// name only as TLS servername), so a DNS answer that changes between the check and the connection is never
// followed. The SMTP side goes through @plimail/smtp (createSmtpTransport, SMTP_DISABLED honoured).
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { AccountErrorCode } from '@plimail/contract';
import { isBlockedAddress } from '@plimail/core';
import { extractImapError, forceClose, isAuthFailure } from '@plimail/imap';
import {
  accountTransportOptions,
  createSmtpTransport,
  SMTP_DISABLED_TEXT,
  type SmtpTransport,
  smtpDisabled,
} from '@plimail/smtp';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { classifyAccountError } from './errorCodes.ts';
import type { ConnectionSettings } from './store.ts';

export type ProbeResult = { ok: true } | { ok: false; code: AccountErrorCode; error: string };

export type ImapProbeTarget = {
  host: string;
  port: number;
  /** Implicit TLS (port x993); STARTTLS otherwise, required unless the policy allows insecure TLS. */
  secure: boolean;
  user: string;
  pass: string;
  skipTlsVerify: boolean;
  email: string;
};

export type SmtpProbeTarget = {
  host: string;
  port: number;
  tls: string;
  user: string;
  pass: string;
  skipTlsVerify: boolean;
  email: string;
};

export type AccountProber = {
  imap(target: ImapProbeTarget, policy: ConnectionSettings, timeoutMs: number): Promise<ProbeResult>;
  smtp(target: SmtpProbeTarget, policy: ConnectionSettings, timeoutMs: number): Promise<ProbeResult>;
};

type ImapClient = Pick<ImapFlow, 'connect' | 'logout' | 'on'>;

export type ProberOptions = {
  lookup?: (host: string) => Promise<string[]>;
  createImapClient?: (options: ImapFlowOptions) => ImapClient;
  createSmtpTransport?: (options: SMTPTransport.Options) => Pick<SmtpTransport, 'verify' | 'close'>;
  env?: { SMTP_EHLO_NAME?: string; APP_URL?: string };
};

const systemLookup = async (host: string) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

const MAX_ERROR_LENGTH = 300;

/** The text shown to the user: never the password, even if a server echoed it back. */
export function scrubbedError(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 3) out = out.split(s).join('***');
  return out.length > MAX_ERROR_LENGTH ? `${out.slice(0, MAX_ERROR_LENGTH)}...` : out;
}

class ProbeTimeout extends Error {}

function within<T>(work: Promise<T>, ms: number, label: string, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout();
        reject(new ProbeTimeout(`${label} connection timed out after ${Math.round(ms / 1000)}s`));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Resolves the host once and checks every address. Returns the addresses to connect to, or the refusal text.
 */
async function checkedAddresses(
  label: 'IMAP' | 'SMTP',
  host: string,
  policy: ConnectionSettings,
  resolve: (host: string) => Promise<string[]>,
): Promise<string[] | string> {
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await resolve(host);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) return `${label}: host ${host} did not resolve`;
  if (!policy.allowPrivateHosts && addresses.some(isBlockedAddress)) {
    return `${label}: Host resolves to a private or reserved IP address`;
  }
  return addresses;
}

const failed = (email: string, error: string, authFailure: boolean): ProbeResult => ({
  ok: false,
  code: classifyAccountError({ oauth_provider: null, email_address: email }, error, { authFailure }),
  error,
});

export function createAccountProber(opts: ProberOptions = {}): AccountProber {
  const resolve = opts.lookup ?? systemLookup;
  const newImap = opts.createImapClient ?? ((o: ImapFlowOptions) => new ImapFlow(o));
  const newSmtp = opts.createSmtpTransport ?? createSmtpTransport;

  return {
    async imap(t, policy, timeoutMs) {
      const addresses = await checkedAddresses('IMAP', t.host, policy, resolve);
      if (typeof addresses === 'string') return failed(t.email, addresses, false);
      const servername = isIP(t.host) ? undefined : t.host;
      const client = newImap({
        host: addresses[0] as string,
        port: t.port,
        secure: t.secure,
        ...(!t.secure && !policy.allowInsecureTls ? { doSTARTTLS: true } : {}),
        ...(servername ? { servername } : {}),
        auth: { user: t.user, pass: t.pass },
        logger: false,
        disableAutoIdle: true,
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: timeoutMs,
        tls: {
          ...(servername ? { servername } : {}),
          rejectUnauthorized: !(policy.allowInsecureTls && t.skipTlsVerify),
        },
      });
      // An unhandled 'error' event would take the process down.
      client.on('error', () => {});
      try {
        await within(client.connect(), timeoutMs, 'IMAP', () => forceClose(client as ImapFlow));
      } catch (err) {
        forceClose(client as ImapFlow);
        const text = err instanceof ProbeTimeout ? err.message : `IMAP: ${extractImapError(err)}`;
        const auth = (err as { authenticationFailed?: unknown })?.authenticationFailed === true;
        return failed(t.email, scrubbedError(text, [t.pass]), auth || isAuthFailure(text));
      }
      // Logged in: LOGOUT politely, bounded, then the socket goes whatever happens.
      await within(client.logout(), 2_000, 'IMAP', () => {}).catch(() => {});
      forceClose(client as ImapFlow);
      return { ok: true };
    },

    async smtp(t, policy, timeoutMs) {
      // With sending off, no host is looked up and no SMTP server is contacted.
      if (smtpDisabled()) return { ok: false, code: 'connection', error: SMTP_DISABLED_TEXT };
      const addresses = await checkedAddresses('SMTP', t.host, policy, resolve);
      if (typeof addresses === 'string') return failed(t.email, addresses, false);
      let options: SMTPTransport.Options;
      try {
        options = accountTransportOptions(
          {
            email_address: t.email,
            auth_user: t.user,
            auth_pass: t.pass,
            smtp_auth_user: null,
            smtp_auth_pass: null,
            smtp_host: t.host,
            smtp_port: t.port,
            smtp_tls: t.tls,
            imap_skip_tls_verify: t.skipTlsVerify,
            oauth_provider: null,
            oauth_access_token: null,
          },
          policy,
          (v) => v,
          opts.env ?? process.env,
          isIP(t.host) ? undefined : t.host,
        );
      } catch (err) {
        // Plain-text SMTP refused by the policy.
        return failed(t.email, err instanceof Error ? err.message : String(err), false);
      }
      let transport: Pick<SmtpTransport, 'verify' | 'close'>;
      try {
        transport = newSmtp({
          ...options,
          host: addresses[0] as string,
          connectionTimeout: timeoutMs,
          greetingTimeout: timeoutMs,
          socketTimeout: timeoutMs,
        });
      } catch (err) {
        return failed(t.email, err instanceof Error ? err.message : String(err), false);
      }
      try {
        await within(transport.verify(), timeoutMs, 'SMTP', () => transport.close());
        return { ok: true };
      } catch (err) {
        const e = err as { message?: string; code?: string; responseCode?: number };
        const text = err instanceof ProbeTimeout ? err.message : `SMTP: ${e.message ?? String(err)}`;
        const auth = e.code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 534;
        return failed(t.email, scrubbedError(text, [t.pass]), auth);
      } finally {
        transport.close();
      }
    },
  };
}
