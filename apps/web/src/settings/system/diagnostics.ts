// The diagnostic report of Réglages > Système: what to paste into a bug report. Text only: the browser's half
// (what the screen already knows) and the server's half (`diagnostics.report`). Nothing identifying goes in: no
// password, token, mailbox address, account name, server host or message. Accounts are told apart by a
// pseudonym (`ref`, the same HMAC of the account id the server computes with the report's salt), and an error
// text is cleaned of addresses, URLs, long opaque strings and the account names and hosts before it is written.
import type { DiagnosticsReportBody } from '@plimail/contract';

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
  return text
    .replace(/[^\s<>"'()]+@[^\s<>"'()]+/g, '[adresse]')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi, '[lien]')
    .replace(/\b(pass(word)?|pwd|token|secret|key|auth)(=|:)\s*\S+/gi, '$1$3 [masqué]')
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, '[masqué]')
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
  const lines = [
    '== Serveur ==',
    `Node : ${s.server.node}, en marche depuis ${s.server.uptimeSeconds} s`,
    `Base de données : ${s.database.ok ? `ok (${s.database.latencyMs} ms)` : 'ne répond pas'}, migration ${s.database.migrations.latest} (${s.database.migrations.count})`,
    `Total : ${s.totals.accounts} comptes, ${s.totals.folders} dossiers, ${s.totals.messages} messages en cache, ${s.totals.pendingFlagPushes} changements de drapeau en attente`,
  ];
  for (const a of s.accounts) {
    const errors = Object.entries(a.recentErrors)
      .map(([code, n]) => `${code} x${n}`)
      .join(', ');
    lines.push(
      `Compte ${a.ref} : ${a.provider}, ${a.authType === 'oauth' ? 'OAuth' : 'mot de passe'}, ${a.enabled ? 'actif' : 'désactivé'}`,
      `  moteur : ${a.state}, mode ${dash(a.mode)}, ${a.connected ? 'connecté' : 'non connecté'}, ${a.idling ? 'IDLE actif' : 'IDLE inactif'}${a.problem ? ', problème signalé' : ''}`,
      `  dernière synchronisation il y a ${a.lastSyncAgeSeconds ?? '?'} s, ${a.folders} dossiers, ${a.messages} messages, ${a.pendingFlagPushes} drapeaux en attente`,
    );
    if (a.syncErrorCode) lines.push(`  erreur enregistrée : ${a.syncErrorCode}`);
    if (errors) lines.push(`  erreurs récentes : ${errors}`);
  }
  return lines;
}

export function buildReport(r: ReportInput): string {
  const hidden = r.hide.filter((v) => v.length >= 3).sort((a, b) => b.length - a.length);
  const hideRe = hidden.length ? new RegExp(hidden.map(escapeRe).join('|'), 'gi') : null;
  const clean = (text: string) => redact(hideRe ? text.replace(hideRe, '[masqué]') : text);
  const lines: string[] = [
    'Rapport de diagnostic Plimail',
    `Généré le ${r.generatedAt}`,
    '',
    '== Versions ==',
    `Application web : ${r.webVersion}`,
    `Serveur : ${r.server ? `${r.server.version} (${r.server.sha.slice(0, 12)})` : 'inconnu'}`,
    `Navigateur : ${r.userAgent}`,
    `Langue : ${r.language}`,
    '',
  ];
  if (r.serverReport) lines.push(...serverLines(r.serverReport), '');
  else lines.push('== Serveur ==', 'partie serveur indisponible', '');
  lines.push(`== Comptes (${r.accounts.length}) ==`);
  r.accounts.forEach((a, i) => {
    lines.push(
      `Compte ${i + 1} : ${a.ref ?? 'sans pseudonyme'}`,
      `  fournisseur : ${a.provider}`,
      `  actif : ${a.enabled === false ? 'non' : 'oui'}`,
      `  dernière synchronisation : ${dash(a.lastSync)}`,
    );
    if (a.engine) {
      lines.push(
        `  état : ${a.engine.state}, mode ${dash(a.engine.mode)}, ${a.engine.connected ? 'connecté' : 'non connecté'}, ${a.engine.idling ? 'IDLE actif' : 'IDLE inactif'}`,
      );
    }
    if (a.syncError) lines.push(`  erreur : ${dash(a.syncErrorCode)} ${clean(a.syncError)}`);
    for (const e of a.engine?.recentErrors.slice(0, 5) ?? []) {
      lines.push(`  erreur récente : ${e.at} ${e.code} ${clean(e.error)}`);
    }
  });
  lines.push('', '== Erreurs de la page ==');
  if (r.pageErrors.length === 0) lines.push('aucune');
  for (const e of r.pageErrors.slice(0, 10)) lines.push(`${e.at} ${clean(e.message)}`);
  return `${lines.join('\n')}\n`;
}
