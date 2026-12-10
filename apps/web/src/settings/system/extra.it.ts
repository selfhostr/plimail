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
  noRef: 'senza pseudonimo',
  provider: (name: string) => `  fornitore: ${name}`,
  active: (on: boolean) => `  attivo: ${on ? 'sì' : 'no'}`,
  lastSync: (at: string) => `  ultima sincronizzazione: ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  stato: ${state}, modalità ${mode}, ${connected ? 'connesso' : 'non connesso'}, ${idling ? 'IDLE attivo' : 'IDLE non attivo'}`,
  error: (code: string, text: string) => `  errore: ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  errore recente: ${at} ${code} ${text}`,
  pageErrors: '== Errori di pagina ==',
  serverTitle: '== Server ==',
  serverUnavailable: 'parte server non disponibile',
  node: (node: string, uptime: number) => `Node: ${node}, attivo da ${uptime} s`,
  database: (state: string, latest: string, count: number) =>
    `Database: ${state}, migrazione ${latest} (${count})`,
  databaseOk: (ms: number | null) => `ok (${ms ?? '?'} ms)`,
  databaseDown: 'non risponde',
  totals: (accounts: number, folders: number, messages: number, flags: number) =>
    `Totale: ${accounts} account, ${folders} cartelle, ${messages} messaggi in cache, ${flags} modifiche di flag in attesa`,
  serverAccount: (ref: string, provider: string, oauth: boolean, on: boolean) =>
    `Account ${ref}: ${provider}, ${oauth ? 'OAuth' : 'password'}, ${on ? 'attivo' : 'disattivato'}`,
  serverEngine: (state: string, mode: string, connected: boolean, idling: boolean, problem: boolean) =>
    `  motore: ${state}, modalità ${mode}, ${connected ? 'connesso' : 'non connesso'}, ${idling ? 'IDLE attivo' : 'IDLE non attivo'}${problem ? ', problema segnalato' : ''}`,
  serverSync: (age: number | null, folders: number, messages: number, flags: number) =>
    `  ultima sincronizzazione ${age ?? '?'} s fa, ${folders} cartelle, ${messages} messaggi, ${flags} flag in attesa`,
  savedError: (code: string) => `  errore registrato: ${code}`,
  recentErrors: (list: string) => `  errori recenti: ${list}`,
  none: 'nessuno',
  address: '[indirizzo]',
  link: '[link]',
  masked: '[nascosto]',
};
