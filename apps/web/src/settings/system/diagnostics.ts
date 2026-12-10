// The diagnostic report of Réglages > Système: what to paste into a bug report. Text only: the browser's half
// (what the screen already knows) and the server's half (`diagnostics.report`). Nothing identifying goes in: no
// password, token, mailbox address, account name, server host or message. Accounts are told apart by a
// pseudonym (`ref`, the same HMAC of the account id the server computes with the report's salt), and an error
// text is cleaned of addresses, URLs, long opaque strings and the account names and hosts before it is written.
import type { DiagnosticsReportBody } from '@plimail/contract';
import { dg } from './extra.ts';

export type ReportAccount = {
  /** The pseudonym shared with the server half; null when the browser cannot compute it. */
  ref: string | null;
  /** A coarse label (`gmail`, `outlook`, `autre`), never the host. */
  provider: string;
  enabled: boolean | null;
  lastSync: string | null;
  syncError: string | null;
  syncErrorCode: string | null;
  /** The engine's own view, when the server has it. */
  engine?: {
    state: string;
    mode: string | null;
    connected: boolean;
    idling: boolean;
    recentErrors: { at: string; code: string; error: string }[];
  };
};

export type ReportInput = {
  generatedAt: string;
  webVersion: string;
  server: { version: string; sha: string } | null;
  /** The answer of `diagnostics.report`; null when the call failed. */
  serverReport: DiagnosticsReportBody | null;
  /** Account names and hosts of this user: replaced wherever an error text quotes them. */
  hide: string[];
  userAgent: string;
  language: string;
  accounts: ReportAccount[];
  /** Errors the page itself caught, newest first. */
  pageErrors: { at: string; message: string }[];
};

/** Removes what could identify a person or open a door: addresses, URLs, hex or base64 runs, `key=value` secrets. */
export function redact(text: string): string {
  const d = dg;
  return text
    .replace(/[^\s<>"'()]+@[^\s<>"'()]+/g, d.address)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi, d.link)
    .replace(
      /\b(pass(word)?|pwd|token|secret|key|auth)(=|:)\s*\S+/gi,
      (_m, key: string, _w, sep: string) => `${key}${sep} ${d.masked}`,
    )
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, d.masked)
    .slice(0, 300);
}

/** `HMAC-SHA256(key = salt, message = account id)`, hex, 10 characters: the same as `accountRef` of the API. */
export async function accountRef(salt: string, accountId: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', enc.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = new Uint8Array(await subtle.sign('HMAC', key, enc.encode(accountId)));
  return [...mac]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 10);
}

/** A fresh salt for one report: 32 hex characters. */
export function newSalt(): string {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** A coarse service label from the host: the host itself must not reach the report. */
export function providerLabel(host: string | null, oauthProvider: string | null): string {
  if (oauthProvider === 'google' || /google|gmail/i.test(host ?? '')) return 'gmail';
  if (oauthProvider === 'microsoft' || /outlook|office365|hotmail|live\.com/i.test(host ?? ''))
    return 'outlook';
  return 'autre';
}

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const dash = (v: string | null | undefined) => (v && v.length > 0 ? v : '-');

function serverLines(s: DiagnosticsReportBody): string[] {
  const d = dg;
  const lines = [
    d.serverTitle,
    d.node(s.server.node, s.server.uptimeSeconds),
    d.database(
      s.database.ok ? d.databaseOk(s.database.latencyMs) : d.databaseDown,
      s.database.migrations.latest,
      s.database.migrations.count,
    ),
    d.totals(s.totals.accounts, s.totals.folders, s.totals.messages, s.totals.pendingFlagPushes),
  ];
  for (const a of s.accounts) {
    const errors = Object.entries(a.recentErrors)
      .map(([code, n]) => `${code} x${n}`)
      .join(', ');
    lines.push(
      d.serverAccount(a.ref, a.provider, a.authType === 'oauth', a.enabled),
      d.serverEngine(a.state, dash(a.mode), a.connected, a.idling, a.problem),
      d.serverSync(a.lastSyncAgeSeconds, a.folders, a.messages, a.pendingFlagPushes),
    );
    if (a.syncErrorCode) lines.push(d.savedError(a.syncErrorCode));
    if (errors) lines.push(d.recentErrors(errors));
  }
  return lines;
}

export function buildReport(r: ReportInput): string {
  const d = dg;
  const hidden = r.hide.filter((v) => v.length >= 3).sort((a, b) => b.length - a.length);
  const hideRe = hidden.length ? new RegExp(hidden.map(escapeRe).join('|'), 'gi') : null;
  const clean = (text: string) => redact(hideRe ? text.replace(hideRe, d.masked) : text);
  const lines: string[] = [
    d.title,
    d.generated(r.generatedAt),
    '',
    d.versions,
    d.web(r.webVersion),
    d.server(r.server ? `${r.server.version} (${r.server.sha.slice(0, 12)})` : d.unknown),
    d.browser(r.userAgent),
    d.language(r.language),
    '',
  ];
  if (r.serverReport) lines.push(...serverLines(r.serverReport), '');
  else lines.push(d.serverTitle, d.serverUnavailable, '');
  lines.push(d.accounts(r.accounts.length));
  r.accounts.forEach((a, i) => {
    lines.push(
      d.account(i + 1, a.ref ?? d.noRef),
      d.provider(a.provider),
      d.active(a.enabled !== false),
      d.lastSync(dash(a.lastSync)),
    );
    if (a.engine) {
      lines.push(d.engine(a.engine.state, dash(a.engine.mode), a.engine.connected, a.engine.idling));
    }
    if (a.syncError) lines.push(d.error(dash(a.syncErrorCode), clean(a.syncError)));
    for (const e of a.engine?.recentErrors.slice(0, 5) ?? []) {
      lines.push(d.recentError(e.at, e.code, clean(e.error)));
    }
  });
  lines.push('', d.pageErrors);
  if (r.pageErrors.length === 0) lines.push(d.none);
  for (const e of r.pageErrors.slice(0, 10)) lines.push(`${e.at} ${clean(e.message)}`);
  return `${lines.join('\n')}\n`;
}
