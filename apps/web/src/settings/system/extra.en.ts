import type { Shape } from '../../i18n/core.ts';
import type { dg as fr } from './extra.ts';

export const dg: Shape<typeof fr> = {
  title: 'Plimail diagnostic report',
  generated: (at: string) => `Generated on ${at}`,
  versions: '== Versions ==',
  web: (version: string) => `Web app: ${version}`,
  server: (version: string) => `Server: ${version}`,
  unknown: 'unknown',
  browser: (ua: string) => `Browser: ${ua}`,
  language: (code: string) => `Language: ${code}`,
  accounts: (n: number) => `== Accounts (${n}) ==`,
  account: (n: number, name: string) => `Account ${n}: ${name}`,
  noRef: 'no pseudonym',
  provider: (name: string) => `  provider: ${name}`,
  active: (on: boolean) => `  enabled: ${on ? 'yes' : 'no'}`,
  lastSync: (at: string) => `  last sync: ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  state: ${state}, mode ${mode}, ${connected ? 'connected' : 'not connected'}, ${idling ? 'IDLE active' : 'IDLE inactive'}`,
  error: (code: string, text: string) => `  error: ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  recent error: ${at} ${code} ${text}`,
  pageErrors: '== Page errors ==',
  serverTitle: '== Server ==',
  serverUnavailable: 'server part unavailable',
  node: (node: string, uptime: number) => `Node: ${node}, up for ${uptime} s`,
  database: (state: string, latest: string, count: number) =>
    `Database: ${state}, migration ${latest} (${count})`,
  databaseOk: (ms: number | null) => `ok (${ms ?? '?'} ms)`,
  databaseDown: 'not answering',
  totals: (accounts: number, folders: number, messages: number, flags: number) =>
    `Total: ${accounts} accounts, ${folders} folders, ${messages} cached messages, ${flags} pending flag changes`,
  serverAccount: (ref: string, provider: string, oauth: boolean, on: boolean) =>
    `Account ${ref}: ${provider}, ${oauth ? 'OAuth' : 'password'}, ${on ? 'enabled' : 'disabled'}`,
  serverEngine: (state: string, mode: string, connected: boolean, idling: boolean, problem: boolean) =>
    `  engine: ${state}, mode ${mode}, ${connected ? 'connected' : 'not connected'}, ${idling ? 'IDLE active' : 'IDLE inactive'}${problem ? ', problem reported' : ''}`,
  serverSync: (age: number | null, folders: number, messages: number, flags: number) =>
    `  last sync ${age ?? '?'} s ago, ${folders} folders, ${messages} messages, ${flags} pending flags`,
  savedError: (code: string) => `  stored error: ${code}`,
  recentErrors: (list: string) => `  recent errors: ${list}`,
  none: 'none',
  address: '[address]',
  link: '[link]',
  masked: '[hidden]',
};
