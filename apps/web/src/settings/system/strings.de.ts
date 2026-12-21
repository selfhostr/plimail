import type { Shape } from '../../i18n/core.ts';
import type { y as fr } from './strings.ts';

export const y: Shape<typeof fr> = {
  diagTitle: 'Diagnosebericht',
  diagInfo:
    'Versionen, Zustand des Servers und der Synchronisierung jedes Kontos, aktuelle Fehler. Konten erscheinen als Code: Es sind weder Passwörter, Tokens, Adressen, Kontonamen, Server noch Nachrichten enthalten.',
  diagMake: 'Bericht erstellen',
  diagRefresh: 'Erneut erstellen',
  diagCopy: 'Bericht kopieren',
  diagCopied: 'Bericht kopiert.',
  diagCopyFailed:
    'Der Browser hat das Kopieren verweigert: Markieren Sie den Text und kopieren Sie ihn von Hand.',
  versions: 'Versionen',
  web: 'Web-App',
  server: 'Server',
  revision: 'Revision',
  loading: 'Wird geladen…',
  unavailable: 'Nicht verfügbar',
  links: 'Links',
  source: 'Quellcode',
  docs: 'Dokumentation',
  issues: 'Problem melden',
  open: 'Öffnen',
  licenses: 'Lizenzen',
  ownLicense: 'Plimail',
  thirdParty: 'Verwendete Bibliotheken und Ressourcen',
  credits: 'Entwickelt von @laupernoe und @Theroxat, mit Hilfe von Claude.',
  help: 'Hilfe',
};
