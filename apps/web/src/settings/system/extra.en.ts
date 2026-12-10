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
  host: (host: string) => `  server: ${host}`,
  active: (on: boolean) => `  enabled: ${on ? 'yes' : 'no'}`,
  lastSync: (at: string) => `  last sync: ${at}`,
  engine: (state: string, mode: string, connected: boolean, idling: boolean) =>
    `  state: ${state}, mode ${mode}, ${connected ? 'connected' : 'not connected'}, ${idling ? 'IDLE active' : 'IDLE inactive'}`,
  error: (code: string, text: string) => `  error: ${code} ${text}`,
  recentError: (at: string, code: string, text: string) => `  recent error: ${at} ${code} ${text}`,
  pageErrors: '== Page errors ==',
  none: 'none',
  address: '[address]',
  link: '[link]',
  masked: '[hidden]',
};
