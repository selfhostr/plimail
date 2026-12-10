import type { Shape } from '../../i18n/core.ts';
import type { dg as fr } from './extra.ts';

export const dg: Shape<typeof fr> = {
  title: 'Rapporto diagnostico di Plimail',
  generated: (at: string) => `Generato il ${at}`,
  versions: '== Versioni ==',
  web: (version: string) => `App web: ${version}`,
  server: (version: string) => `Server: ${version}`,
  unknown: 'sconosciuta',
  browser: (ua: string) => `Browser: ${ua}`,
  language: (code: string) => `Lingua: ${code}`,
  accounts: (n: number) => `== Account (${n}) ==`,
  account: (n: number, name: string) => `Account ${n}: ${name}`,
  host: (host: string) => `  server: ${host}`,
  active: (on: boolean) => `  attivo: ${on ? 'sì' : 'no'}`,
  lastSync: (at: string) => `  ultima sincronizzazione: ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  stato: ${state}, modalità ${mode}, ${connected ? 'connesso' : 'non connesso'}, ${idling ? 'IDLE attivo' : 'IDLE non attivo'}`,
  error: (code: string, text: string) => `  errore: ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  errore recente: ${at} ${code} ${text}`,
  pageErrors: '== Errori di pagina ==',
  none: 'nessuno',
  address: '[indirizzo]',
  link: '[link]',
  masked: '[nascosto]',
};
