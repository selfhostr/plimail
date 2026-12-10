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
  host: (host: string) => `  Server: ${host}`,
  active: (on: boolean) => `  aktiviert: ${on ? 'ja' : 'nein'}`,
  lastSync: (at: string) => `  letzte Synchronisierung: ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  Status: ${state}, Modus ${mode}, ${connected ? 'verbunden' : 'nicht verbunden'}, ${idling ? 'IDLE aktiv' : 'IDLE inaktiv'}`,
  error: (code: string, text: string) => `  Fehler: ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  letzter Fehler: ${at} ${code} ${text}`,
  pageErrors: '== Seitenfehler ==',
  none: 'keine',
  address: '[Adresse]',
  link: '[Link]',
  masked: '[ausgeblendet]',
};
