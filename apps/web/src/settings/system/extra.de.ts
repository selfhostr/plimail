import type { Shape } from '../../i18n/core.ts';
import type { dg as fr } from './extra.ts';

export const dg: Shape<typeof fr> = {
  title: 'Plimail-Diagnosebericht',
  generated: (at: string) => `Erstellt am ${at}`,
  versions: '== Versionen ==',
  web: (version: string) => `Web-App: ${version}`,
  server: (version: string) => `Server: ${version}`,
  unknown: 'unbekannt',
  browser: (ua: string) => `Browser: ${ua}`,
  language: (code: string) => `Sprache: ${code}`,
  accounts: (n: number) => `== Konten (${n}) ==`,
  account: (n: number, name: string) => `Konto ${n}: ${name}`,
  noRef: 'kein Pseudonym',
  provider: (name: string) => `  Anbieter: ${name}`,
  active: (on: boolean) => `  aktiviert: ${on ? 'ja' : 'nein'}`,
  lastSync: (at: string) => `  letzte Synchronisierung: ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  Status: ${state}, Modus ${mode}, ${connected ? 'verbunden' : 'nicht verbunden'}, ${idling ? 'IDLE aktiv' : 'IDLE inaktiv'}`,
  error: (code: string, text: string) => `  Fehler: ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  letzter Fehler: ${at} ${code} ${text}`,
  pageErrors: '== Seitenfehler ==',
  serverTitle: '== Server ==',
  serverUnavailable: 'Serverteil nicht verfügbar',
  node: (node: string, uptime: number) => `Node: ${node}, läuft seit ${uptime} s`,
  database: (state: string, latest: string, count: number) =>
    `Datenbank: ${state}, Migration ${latest} (${count})`,
  databaseOk: (ms: number | null) => `ok (${ms ?? '?'} ms)`,
  databaseDown: 'antwortet nicht',
  totals: (accounts: number, folders: number, messages: number, flags: number) =>
    `Gesamt: ${accounts} Konten, ${folders} Ordner, ${messages} zwischengespeicherte Nachrichten, ${flags} ausstehende Markierungsänderungen`,
  serverAccount: (ref: string, provider: string, oauth: boolean, on: boolean) =>
    `Konto ${ref}: ${provider}, ${oauth ? 'OAuth' : 'Passwort'}, ${on ? 'aktiv' : 'deaktiviert'}`,
  serverEngine: (state: string, mode: string, connected: boolean, idling: boolean, problem: boolean) =>
    `  Engine: ${state}, Modus ${mode}, ${connected ? 'verbunden' : 'nicht verbunden'}, ${idling ? 'IDLE aktiv' : 'IDLE inaktiv'}${problem ? ', Problem gemeldet' : ''}`,
  serverSync: (age: number | null, folders: number, messages: number, flags: number) =>
    `  letzte Synchronisierung vor ${age ?? '?'} s, ${folders} Ordner, ${messages} Nachrichten, ${flags} ausstehende Markierungen`,
  savedError: (code: string) => `  gespeicherter Fehler: ${code}`,
  recentErrors: (list: string) => `  letzte Fehler: ${list}`,
  none: 'keine',
  address: '[Adresse]',
  link: '[Link]',
  masked: '[ausgeblendet]',
};
