// The diagnostic report of Réglages > Système: what to paste into a bug report. Text only, built from what the
// screen already knows. Nothing secret goes in: no password, token, mailbox address or message, and an error
// text is cleaned of addresses, URLs and long opaque strings before it is written.

export type ReportAccount = {
  name: string;
  /** The provider's server name (`imap.example.org`), not the mailbox. */
  host: string | null;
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

const dash = (v: string | null | undefined) => (v && v.length > 0 ? v : '-');

export function buildReport(r: ReportInput): string {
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
    `== Comptes (${r.accounts.length}) ==`,
  ];
  r.accounts.forEach((a, i) => {
    lines.push(
      `Compte ${i + 1} : ${a.name}`,
      `  serveur : ${dash(a.host)}`,
      `  actif : ${a.enabled === false ? 'non' : 'oui'}`,
      `  dernière synchronisation : ${dash(a.lastSync)}`,
    );
    if (a.engine) {
      lines.push(
        `  état : ${a.engine.state}, mode ${dash(a.engine.mode)}, ${a.engine.connected ? 'connecté' : 'non connecté'}, ${a.engine.idling ? 'IDLE actif' : 'IDLE inactif'}`,
      );
    }
    if (a.syncError) lines.push(`  erreur : ${dash(a.syncErrorCode)} ${redact(a.syncError)}`);
    for (const e of a.engine?.recentErrors.slice(0, 5) ?? []) {
      lines.push(`  erreur récente : ${e.at} ${e.code} ${redact(e.error)}`);
    }
  });
  lines.push('', '== Erreurs de la page ==');
  if (r.pageErrors.length === 0) lines.push('aucune');
  for (const e of r.pageErrors.slice(0, 10)) lines.push(`${e.at} ${redact(e.message)}`);
  return `${lines.join('\n')}\n`;
}
